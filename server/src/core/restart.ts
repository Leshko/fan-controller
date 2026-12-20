/** Ends the process so the service manager starts it again. */
export function restartApp(): void {
  // SIGTERM runs the shutdown hooks (MQTT says "offline", streams close)...
  process.kill(process.pid, 'SIGTERM');
  // ...and this makes sure a stuck hook cannot keep the old process alive.
  setTimeout(() => process.exit(0), 5_000).unref();
}
