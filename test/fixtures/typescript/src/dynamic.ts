export function dynamic(run: () => void, receiver: { run(): void }) {
  run();
  receiver.run();
}
