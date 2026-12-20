"""Runs cc1101.py against a pretend chip: python3 server/test/cc1101_test.py"""

import pathlib
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "src" / "rf"))
import cc1101  # noqa: E402

CHASE = "1110111010001000111011101110100010001110"


class FakeChip:
    """Enough of a CC1101 to play its buffer at the programmed speed."""

    def __init__(self, present=True):
        self.present = present
        self.registers = {}
        self.fifo = bytearray()
        self.played = bytearray()
        self.sending = False
        self.dry = False
        self.now = 0.0
        self.owed = 0.0
        self.most = 0
        self.strobes = []

    def transfer(self, data):
        data = list(data)
        if not self.present:
            return bytes(len(data))
        head, rest = data[0], data[1:]
        address = head & 0x3F
        if head & 0x80:
            if head & 0x40:
                value = {
                    cc1101.VERSION: 0x14,
                    cc1101.TXBYTES: len(self.fifo) | (0x80 if self.dry else 0),
                }[address]
            else:
                value = self.registers[address]
            return bytes([0, value])
        if not rest:
            self.strobes.append(address)
            if address == cc1101.STX:
                self.sending = True
            elif address in (cc1101.SIDLE, cc1101.SRES):
                self.sending = False
            elif address == cc1101.SFTX:
                self.fifo.clear()
        elif address == cc1101.TXFIFO:
            assert len(rest) == 1 or head & 0x40
            self.fifo += bytes(rest)
            self.most = max(self.most, len(self.fifo))
        elif address == cc1101.PATABLE:
            self.registers[address] = rest
        else:
            assert len(rest) == 1 or head & 0x40
            for i, value in enumerate(rest):
                self.registers[address + i] = value
        return bytes(len(data))

    def slice_seconds(self):
        exponent = self.registers[0x10] & 0x0F
        mantissa = self.registers[0x11]
        return 2**28 / ((256 + mantissa) * 2**exponent * cc1101.CRYSTAL_HZ)

    def sleep(self, seconds):
        self.now += seconds
        if not self.sending or self.dry:
            return
        self.owed += seconds / (self.slice_seconds() * 8)
        while self.owed >= 1:
            self.owed -= 1
            if not self.fifo:
                self.dry = True
                return
            self.played.append(self.fifo.pop(0))


def bits(data):
    return "".join(f"{byte:08b}" for byte in data)


class Sending(unittest.TestCase):
    def play(self, code, bit0, bit1, repeat, pause, frequency=433_939_000, sleep=None):
        fake = FakeChip()
        chip = cc1101.Cc1101(fake, sleep or fake.sleep)
        data, tick = cc1101.render(code, bit0, bit1, repeat, pause)
        chip.reset()
        chip.configure(frequency, tick, cc1101.power_setting(frequency, -15))
        chip.send(data, tick, clock=lambda: fake.now)
        chip.off()
        return fake, tick

    def test_a_real_press_comes_out_whole_and_on_time(self):
        code = (CHASE * 4)[:129]
        fake, tick = self.play(code, 250, 250, 4, 7950)
        self.assertEqual(tick, 250)
        self.assertTrue(bits(fake.played).startswith((code + "0" * 32) * 4))
        self.assertLessEqual(fake.most, cc1101.FIFO_BYTES)
        self.assertAlmostEqual(fake.slice_seconds() * 1e6, 250, delta=1)
        self.assertEqual(fake.strobes[-1], cc1101.SPWD)
        self.assertIn(cc1101.SIDLE, fake.strobes[-3:])

    def test_every_length_is_sent_whole(self):
        for size in range(1, 700, 7):
            code = (CHASE * 20)[:size - 1] + "1"
            fake, _ = self.play(code, 333, 333, 1, 0)
            self.assertTrue(bits(fake.played).startswith(code), size)

    def test_frequency_and_power_for_the_fans(self):
        for hz, power in ((303_941_000, 0x1C), (433_920_000, 0x1D)):
            fake, _ = self.play("101", 333, 333, 1, 1000, hz)
            word = sum(fake.registers[0x0D + i] << s for i, s in enumerate((16, 8, 0)))
            self.assertAlmostEqual(word * cc1101.CRYSTAL_HZ / 65536, hz, delta=200)
            self.assertEqual(fake.registers[cc1101.PATABLE], [0, power])

    def test_symbols_of_different_lengths(self):
        data, tick = cc1101.render("10", 300, 450, 1, 3000)
        self.assertAlmostEqual(tick, 150)
        self.assertTrue(bits(data).startswith("111" + "00" + "0" * 20))

    def test_speeds_across_the_range(self):
        for tick in (20, 50, 250, 333, 368, 1000, 1500):
            exponent, mantissa = cc1101.data_rate(tick)
            self.assertTrue(0 <= exponent <= 15 and 0 <= mantissa <= 255)
            rate = (256 + mantissa) * 2**exponent * cc1101.CRYSTAL_HZ / 2**28
            self.assertAlmostEqual(1e6 / rate / tick, 1, delta=0.003)

    def test_a_pi_that_falls_behind_is_reported(self):
        fake = FakeChip()
        chip = cc1101.Cc1101(fake, lambda _: fake.sleep(1))
        data, tick = cc1101.render(CHASE * 20, 250, 250, 1, 0)
        chip.reset()
        chip.configure(433_920_000, tick, 0x1D)
        with self.assertRaisesRegex(cc1101.Problem, "too busy"):
            chip.send(data, tick, clock=lambda: 0)

    def test_no_module(self):
        chip = cc1101.Cc1101(FakeChip(present=False), lambda _: None)
        with self.assertRaisesRegex(cc1101.Problem, "no CC1101 module answered"):
            chip.reset()

    def test_what_cannot_be_sent(self):
        with self.assertRaisesRegex(cc1101.Problem, "cannot transmit at 350 MHz"):
            cc1101.power_setting(350_000_000, -15)
        with self.assertRaisesRegex(cc1101.Problem, "15 s is the most"):
            cc1101.render("1", 250, 250, 50, 5_000_000)

    def test_the_arguments_the_app_gives(self):
        args = cc1101.parse(
            "-f 433939000 -0 250 -1 251 -r 4 -p 7950 --power=-15 1011".split()
        )
        self.assertEqual(
            (args.frequency, args.bit0, args.bit1, args.repeat, args.pause, args.power, args.code),
            (433939000, 250, 251, 4, 7950, -15, "1011"),
        )


if __name__ == "__main__":
    unittest.main()
