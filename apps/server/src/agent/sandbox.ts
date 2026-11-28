import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';

const MAX_CODE = 20_000;
const MAX_OUTPUT = 6_000;
const DEFAULT_TIMEOUT_MS = 1_500;
const MAX_TIMEOUT_MS = 3_000;
const MEMORY_LIMIT = 8 * 1024 * 1024;
const STACK_LIMIT = 256 * 1024;

let loading: ReturnType<typeof getQuickJS> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function loadQuickJs() {
  loading ??= getQuickJS();
  return loading;
}

function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface CodeRunResult {
  ok: boolean;
  output: string;
}

/**
 * JavaScript only, inside QuickJS compiled to WASM.
 * No host functions are injected, so the guest cannot touch the network,
 * the filesystem or Node. Python is not included: Pyodide does not fit a 256MB machine.
 */
export async function runSandboxedJavaScript(
  code: string,
  options: { signal: AbortSignal; timeoutMs?: number } ,
): Promise<CodeRunResult> {
  const source = code.trim();
  if (!source) return { ok: false, output: 'Пустой код' };
  if (source.length > MAX_CODE) return { ok: false, output: 'Код длиннее 20000 символов' };
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(200, options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const deadline = Date.now() + timeoutMs;
  const interrupt = shouldInterruptAfterDeadline(deadline);
  const wrapped = `var __mh_logs = [];
var console = {
  log: function () {
    var parts = [];
    for (var i = 0; i < arguments.length; i++) {
      var value = arguments[i];
      try { parts.push(typeof value === 'string' ? value : JSON.stringify(value)); }
      catch (e) { parts.push(String(value)); }
    }
    if (__mh_logs.length < 40) __mh_logs.push(parts.join(' ').slice(0, 500));
  }
};
console.warn = console.log;
console.error = console.log;
console.info = console.log;
var __mh_value = (0, eval)(${JSON.stringify(source)});
({ value: __mh_value === undefined ? null : __mh_value, logs: __mh_logs });`;

  return exclusive(async () => {
    if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const QuickJS = await loadQuickJs();
    if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const value = QuickJS.evalCode(wrapped, {
        memoryLimitBytes: MEMORY_LIMIT,
        maxStackSizeBytes: STACK_LIMIT,
        shouldInterrupt: (runtime) => options.signal.aborted || Boolean(interrupt(runtime)),
      });
      const dumped = value as { value?: unknown; logs?: unknown };
      const logs = Array.isArray(dumped?.logs) ? dumped.logs.map((line) => String(line)).join('\n') : '';
      let printed = '';
      try {
        printed = dumped?.value === undefined ? '' : typeof dumped.value === 'string' ? dumped.value : JSON.stringify(dumped.value);
      } catch {
        printed = String(dumped?.value ?? '');
      }
      const output = [printed && `результат: ${printed}`, logs && `вывод:\n${logs}`].filter(Boolean).join('\n').slice(0, MAX_OUTPUT);
      return { ok: true, output: output || 'код выполнился, значения нет' };
    } catch (error) {
      if (options.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const record = error && typeof error === 'object' ? (error as { name?: unknown; message?: unknown }) : null;
      const message =
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : record && (typeof record.name === 'string' || typeof record.message === 'string')
            ? `${String(record.name ?? '')}: ${String(record.message ?? '')}`
            : String(error);
      const interrupted = /interrupt/i.test(message);
      return { ok: false, output: (interrupted ? 'Код прерван: лимит времени или отмена' : message).slice(0, 500) };
    }
  });
}
