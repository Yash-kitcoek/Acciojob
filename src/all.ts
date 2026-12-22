import { fork } from 'child_process';
import path from 'path';

// Runs the three processes on one host, for platforms that only offer a single service.
const children = ['server.js', 'worker.js', 'events/outbox-publisher.js'].map((file) =>
  fork(path.join(__dirname, file))
);

let stopping = false;

function stop(exitCode: number): void {
  if (stopping) return;
  stopping = true;
  children.forEach((child) => child.kill('SIGTERM'));
  setTimeout(() => process.exit(exitCode), 5000);
}

// If any process dies, stop them all so the platform restarts a complete system
children.forEach((child) => child.on('exit', () => stop(1)));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
