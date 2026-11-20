import { spawn } from 'node:child_process';

const children = [];
let closing = false;

function start(name, args, color) {
  const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    // Node >= 20.12 refuses to spawn .cmd/.bat files without a shell (CVE-2024-27980).
    shell: process.platform === 'win32',
  });
  children.push(child);
  const prefix = `\x1b[${color}m[${name}]\x1b[0m`;
  const pipe = (stream, target) => {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) target.write(`${prefix} ${line}\n`);
    });
    stream.on('end', () => {
      if (buffer) target.write(`${prefix} ${buffer}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!closing) {
      console.log(`${prefix} exited with code ${code}; stopping the other process`);
      shutdown();
    }
  });
  return child;
}

function shutdown() {
  if (closing) return;
  closing = true;
  for (const child of children) {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(0), 700);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('\n  ModelHive dev');
console.log('  API  http://localhost:8787');
console.log('  Web  http://localhost:5173\n');
start('api', ['run', 'dev', '-w', '@model-hive/server'], '36');
start('web', ['run', 'dev', '-w', '@model-hive/web'], '35');
