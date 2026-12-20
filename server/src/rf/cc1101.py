#!/usr/bin/env python3
"""Sends an on-off-keyed remote code through a CC1101 module on the Pi's SPI pins.

Takes the same arguments as rpitx's sendook, plus the output power:

    cc1101.py -f 433920000 -0 250 -1 250 -r 4 -p 7950 --power=-15 1011...
    cc1101.py --check        only look whether a module answers

Needs nothing but Python 3 itself: SPI goes through the kernel's /dev/spidev.
Only the SPI pins are used; the module's GDO pins may be left unconnected.

The code is played from the chip's own 64-byte buffer, so the chip keeps the
timing and not this program. It also means that the chip goes quiet by itself
when this program dies half way: the buffer runs dry and the carrier is off.
"""

import argparse
import ctypes
import math
import os
import signal
import struct
import sys
import time

CRYSTAL_HZ = 26_000_000
FIFO_BYTES = 64
SPI_HZ = 500_000
SPI_IOC_WR_MODE = 0x40016B01
SPI_IOC_MESSAGE_1 = 0x40206B00

# Command strobes.
SRES, STX, SIDLE, SPWD, SFTX = 0x30, 0x35, 0x36, 0x39, 0x3B
# Registers and how they are reached.
PATABLE, TXFIFO = 0x3E, 0x3F
BURST, READ = 0x40, 0x80
PARTNUM, VERSION, TXBYTES = 0x30, 0x31, 0x3A

# The chip's slowest and (for this program to keep up) fastest useful symbol.
SLOWEST_TICK_US = 1500
FINEST_TICK_US = 50
MAX_SECONDS = 15
# Silence at the end: what is left in the buffer when the chip is stopped.
TAIL_BYTES = 4

# Output power per band, in dBm, to the chip's PATABLE value (TI datasheet
# SWRS061, "Output Power Programming", and design note DN013).
BANDS = [
    (300_000_000, 348_000_000,
     {-30: 0x12, -20: 0x0D, -15: 0x1C, -10: 0x34, 0: 0x51, 5: 0x85, 7: 0xCB, 10: 0xC2}),
    (387_000_000, 464_000_000,
     {-30: 0x12, -20: 0x0E, -15: 0x1D, -10: 0x34, 0: 0x60, 5: 0x84, 7: 0xC8, 10: 0xC0}),
    (779_000_000, 928_000_000,
     {-30: 0x03, -20: 0x0F, -15: 0x1E, -10: 0x27, 0: 0x50, 5: 0x81, 7: 0xCB, 10: 0xC2}),
]


class Problem(Exception):
    """Something to tell the user, as it is."""


def power_setting(frequency_hz, dbm):
    for low, high, powers in BANDS:
        if low <= frequency_hz <= high:
            return powers[dbm]
    raise Problem(
        f"the CC1101 cannot transmit at {frequency_hz / 1e6:g} MHz "
        "(it covers 300-348, 387-464 and 779-928 MHz)"
    )


def choose_tick(bit0_us, bit1_us, pause_us):
    """The chip sends equal slices: the longest one that all the durations are
    (nearly) whole multiples of."""
    shortest = min(bit0_us, bit1_us)
    fewest = math.ceil(shortest / SLOWEST_TICK_US)
    best = None
    for parts in range(fewest, fewest + 12):
        tick = shortest / parts
        if best and tick < FINEST_TICK_US:
            break
        error = max(
            abs(round(us / tick) * tick - us) / us
            for us in (bit0_us, bit1_us, pause_us)
            if us > 0
        )
        if best is None or error < best[0] - 1e-9:
            best = (error, tick)
        if error < 0.03:
            break
    return best[1]


def render(code, bit0_us, bit1_us, repeat, pause_us):
    """The whole press as bytes of on/off slices, and how long a slice is."""
    total = repeat * (sum(bit1_us if c == "1" else bit0_us for c in code) + pause_us)
    if total > MAX_SECONDS * 1e6:
        raise Problem(f"that press would take {total / 1e6:.0f} s; {MAX_SECONDS} s is the most")
    tick = choose_tick(bit0_us, bit1_us, pause_us)
    symbols = {
        "0": "0" * max(1, round(bit0_us / tick)),
        "1": "1" * max(1, round(bit1_us / tick)),
    }
    once = "".join(symbols[c] for c in code) + "0" * round(pause_us / tick)
    bits = once * repeat
    bits += "0" * (-len(bits) % 8)
    return int(bits, 2).to_bytes(len(bits) // 8, "big") + bytes(TAIL_BYTES), tick


def data_rate(tick_us):
    """DRATE_E and DRATE_M for one slice per `tick_us`."""
    wanted = 1e6 / tick_us * 2**28 / CRYSTAL_HZ
    exponent = max(0, int(math.log2(wanted / 256)))
    mantissa = round(wanted / 2**exponent) - 256
    if mantissa == 256:
        exponent, mantissa = exponent + 1, 0
    return exponent, mantissa


class Spi:
    def __init__(self, path):
        import fcntl

        self._ioctl = fcntl.ioctl
        try:
            self._fd = os.open(path, os.O_RDWR)
        except FileNotFoundError:
            raise Problem(
                "SPI is off on the Pi - turn it on under Settings, Radio, Set up a CC1101 module"
            ) from None
        except PermissionError:
            raise Problem(
                f"no permission to use {path} - "
                "see Settings, Radio, Set up a CC1101 module"
            ) from None
        # One program at a time; the lock goes when the program does.
        fcntl.flock(self._fd, fcntl.LOCK_EX)
        self._ioctl(self._fd, SPI_IOC_WR_MODE, struct.pack("B", 0))

    def transfer(self, data):
        size = len(data)
        sent = ctypes.create_string_buffer(bytes(data), size)
        got = ctypes.create_string_buffer(size)
        self._ioctl(
            self._fd,
            SPI_IOC_MESSAGE_1,
            struct.pack(
                "=QQIIHBBI",
                ctypes.addressof(sent), ctypes.addressof(got), size, SPI_HZ, 0, 8, 0, 0,
            ),
        )
        return got.raw


class Cc1101:
    def __init__(self, spi, sleep=time.sleep):
        self.spi = spi
        self.sleep = sleep

    def strobe(self, command):
        self.spi.transfer([command])

    def write(self, register, *values):
        self.spi.transfer([register | (BURST if len(values) > 1 else 0), *values])

    def read(self, register):
        return self.spi.transfer([register | READ, 0])[1]

    def status(self, register):
        return self.spi.transfer([register | READ | BURST, 0])[1]

    def tx_bytes(self):
        """Bytes waiting to be sent. Read until two agree: a read may catch the
        counter while it changes (chip errata)."""
        before = self.status(TXBYTES)
        while True:
            now = self.status(TXBYTES)
            if now == before:
                return now
            before = now

    def reset(self):
        """Wakes and resets the chip, and makes sure there is one."""
        self.strobe(SIDLE)
        self.sleep(0.001)
        self.strobe(SRES)
        self.sleep(0.002)
        version = self.status(VERSION)
        # Two patterns written and read back: a loose wire reads as a constant.
        answers = []
        for pattern in (0x55, 0x2A):
            self.write(0x04, pattern)
            answers.append(self.read(0x04) == pattern)
        if version in (0x00, 0xFF) or not all(answers):
            raise Problem(
                "no CC1101 module answered - check its wiring, and that it gets 3.3 V"
            )
        return version

    def off(self):
        self.strobe(SIDLE)
        self.strobe(SFTX)
        self.strobe(SPWD)

    def configure(self, frequency_hz, tick_us, power):
        word = round(frequency_hz * 65536 / CRYSTAL_HZ)
        exponent, mantissa = data_rate(tick_us)
        self.write(0x00, 0x2E)  # GDO2 off
        self.write(0x02, 0x2E)  # GDO0 off
        self.write(0x07, 0x00)  # no address, no status bytes
        self.write(0x08, 0x02)  # from the buffer, endless, no checksum or whitening
        self.write(0x0B, 0x06)
        self.write(0x0D, word >> 16, (word >> 8) & 0xFF, word & 0xFF)
        self.write(0x10, 0xF0 | exponent)
        self.write(0x11, mantissa)
        self.write(0x12, 0x30)  # on-off keying, nothing sent ahead of the code
        self.write(0x17, 0x00)
        self.write(0x18, 0x18)  # calibrate on the way to transmitting
        self.write(0x22, 0x11)  # "1" uses the second power entry, "0" the first
        self.write(0x23, 0xE9, 0x2A, 0x00, 0x1F)
        self.write(0x2C, 0x81, 0x35, 0x09)
        self.write(PATABLE, 0x00, power)

    def send(self, data, tick_us, clock=time.monotonic):
        """Plays `data`, topping the chip's buffer up until all of it is out."""
        self.strobe(SFTX)
        self.write(TXFIFO, *data[:FIFO_BYTES])
        sent = min(len(data), FIFO_BYTES)
        deadline = clock() + len(data) * 8 * tick_us / 1e6 + 1
        pause = min(0.003, FIFO_BYTES * 8 * tick_us / 1e6 / 8)
        self.strobe(STX)
        while True:
            waiting = self.tx_bytes()
            ran_dry = bool(waiting & 0x80)
            waiting &= 0x7F
            if sent == len(data):
                # Only the silence at the end is left.
                if ran_dry or waiting < TAIL_BYTES:
                    return
            elif ran_dry:
                raise Problem("the Pi was too busy to keep up with the code; try again")
            # Not more than there is room for, and never a single byte: a
            # burst of one would be a different command.
            room = min(FIFO_BYTES - waiting, len(data) - sent)
            if room > 1 or (room == 1 and len(data) - sent == 1):
                self.write(TXFIFO, *data[sent:sent + room])
                sent += room
            if clock() > deadline:
                raise Problem("the CC1101 module stopped answering while it was sending")
            self.sleep(pause)


def parse(argv):
    parser = argparse.ArgumentParser(description="Send a remote code through a CC1101")
    parser.add_argument("--device", default="/dev/spidev0.0")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("-f", dest="frequency", type=int)
    parser.add_argument("-0", dest="bit0", type=int)
    parser.add_argument("-1", dest="bit1", type=int)
    parser.add_argument("-r", dest="repeat", type=int, default=1)
    parser.add_argument("-p", dest="pause", type=int, default=0)
    parser.add_argument("--power", type=int, choices=sorted(BANDS[0][2]), default=-15)
    parser.add_argument("code", nargs="?")
    args = parser.parse_args(argv)
    if not args.check:
        if not args.frequency or not args.bit0 or not args.bit1 or not args.code:
            parser.error("-f, -0, -1 and a code are needed")
        if set(args.code) - set("01"):
            parser.error("a code is made of 0s and 1s only")
    return args


def main(argv):
    args = parse(argv)
    # Worked out before the chip is touched: what cannot be sent is refused here.
    if not args.check:
        power = power_setting(args.frequency, args.power)
        data, tick = render(args.code, args.bit0, args.bit1, args.repeat, args.pause)

    # Being told to stop must still switch the transmitter off.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))

    chip = Cc1101(Spi(args.device))
    try:
        version = chip.reset()
        if args.check:
            print(f"CC1101 found (version 0x{version:02x})")
            return
        chip.configure(args.frequency, tick, power)
        chip.send(data, tick)
    finally:
        chip.off()


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (Problem, OSError) as problem:
        print(problem, file=sys.stderr)
        sys.exit(1)
