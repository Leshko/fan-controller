import { describe, expect, it } from 'vitest';
import { streamFrom } from './remote-listener.service.js';

/** Node stands in for rtl_sdr: a program that writes samples until it is stopped. */
const node = process.execPath;
const forever = `
  process.stdout.write(Buffer.alloc(4096, 127));
  setInterval(() => process.stdout.write(Buffer.alloc(4096, 127)), 20);
`;

describe('streamFrom', () => {
  it('passes on what the tool writes until it is stopped, and then says nothing went wrong', async () => {
    const stream = streamFrom(node, ['-e', forever]);
    let bytes = 0;
    const ended: (string | null)[] = [];
    stream.onEnd((problem) => ended.push(problem));

    await new Promise<void>((resolve) => {
      stream.onData((samples) => {
        bytes += samples.length;
        if (bytes >= 8192) resolve();
      });
    });
    await stream.stop();

    expect(bytes).toBeGreaterThanOrEqual(8192);
    expect(ended).toEqual([null]);
  });

  it('says what the tool complained about when it gives up by itself', async () => {
    const stream = streamFrom(node, [
      '-e',
      'console.error("Found 1 device(s)"); console.error("usb_claim_interface error -6"); process.exit(1);',
    ]);

    const problem = await new Promise<string | null>((resolve) => stream.onEnd(resolve));

    expect(problem).toBe('usb_claim_interface error -6');
  });

  it('says so when the tool is not installed', async () => {
    const stream = streamFrom('no-such-receiver-tool', []);

    const problem = await new Promise<string | null>((resolve) => stream.onEnd(resolve));

    expect(problem).toBe('no-such-receiver-tool is not installed');
    // Stopping something that never started must not hang.
    await stream.stop();
  });
});
