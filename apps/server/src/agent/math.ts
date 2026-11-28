const FUNCTIONS: Record<string, { args: number | 'variadic'; call: (args: number[]) => number }> = {
  sqrt: { args: 1, call: ([x]) => Math.sqrt(x ?? NaN) },
  abs: { args: 1, call: ([x]) => Math.abs(x ?? NaN) },
  sin: { args: 1, call: ([x]) => Math.sin(x ?? NaN) },
  cos: { args: 1, call: ([x]) => Math.cos(x ?? NaN) },
  tan: { args: 1, call: ([x]) => Math.tan(x ?? NaN) },
  ln: { args: 1, call: ([x]) => Math.log(x ?? NaN) },
  log: { args: 1, call: ([x]) => Math.log10(x ?? NaN) },
  round: { args: 1, call: ([x]) => Math.round(x ?? NaN) },
  floor: { args: 1, call: ([x]) => Math.floor(x ?? NaN) },
  ceil: { args: 1, call: ([x]) => Math.ceil(x ?? NaN) },
  min: { args: 'variadic', call: (args) => Math.min(...args) },
  max: { args: 'variadic', call: (args) => Math.max(...args) },
};

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const MAX_LENGTH = 300;

class MathParser {
  private index = 0;

  constructor(private readonly input: string) {}

  parse(): number {
    const value = this.expression();
    this.skip();
    if (this.index < this.input.length) {
      throw new Error(`Не понял символ «${this.input[this.index]}»`);
    }
    if (!Number.isFinite(value)) throw new Error('Результат не является конечным числом');
    return value;
  }

  private peek(): string {
    return this.input[this.index] ?? '';
  }

  private skip(): void {
    while (this.index < this.input.length && /\s/.test(this.peek())) this.index += 1;
  }

  private expression(): number {
    let value = this.term();
    for (;;) {
      this.skip();
      const op = this.peek();
      if (op !== '+' && op !== '-') break;
      this.index += 1;
      const right = this.term();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  }

  private term(): number {
    let value = this.power();
    for (;;) {
      this.skip();
      const op = this.peek();
      if (op !== '*' && op !== '/') break;
      this.index += 1;
      const right = this.power();
      if (op === '/' && right === 0) throw new Error('Деление на ноль');
      value = op === '*' ? value * right : value / right;
    }
    return value;
  }

  private power(): number {
    const base = this.unary();
    this.skip();
    if (this.peek() !== '^') return base;
    this.index += 1;
    const exp = this.unary();
    return base ** exp;
  }

  private unary(): number {
    this.skip();
    if (this.peek() === '-') {
      this.index += 1;
      return -this.unary();
    }
    if (this.peek() === '+') {
      this.index += 1;
      return this.unary();
    }
    return this.primary();
  }

  private primary(): number {
    this.skip();
    const char = this.peek();
    if (char === '(') {
      this.index += 1;
      const value = this.expression();
      this.skip();
      if (this.peek() !== ')') throw new Error('Не закрыта скобка');
      this.index += 1;
      return value;
    }
    if (/[0-9.]/.test(char)) return this.number();
    if (/[a-z]/i.test(char)) return this.identifier();
    throw new Error(char ? `Не понял символ «${char}»` : 'Пустое выражение');
  }

  private number(): number {
    const start = this.index;
    while (/[0-9.]/.test(this.peek())) this.index += 1;
    const raw = this.input.slice(start, this.index);
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw)) throw new Error(`Не число: ${raw}`);
    return Number(raw);
  }

  private identifier(): number {
    const start = this.index;
    while (/[a-z]/i.test(this.peek())) this.index += 1;
    const name = this.input.slice(start, this.index).toLowerCase();
    this.skip();
    if (this.peek() === '(') {
      const fn = FUNCTIONS[name];
      if (!fn) throw new Error(`Неизвестная функция ${name}`);
      this.index += 1;
      const args: number[] = [];
      this.skip();
      if (this.peek() !== ')') {
        args.push(this.expression());
        this.skip();
        while (this.peek() === ',') {
          this.index += 1;
          args.push(this.expression());
          this.skip();
        }
      }
      if (this.peek() !== ')') throw new Error('Не закрыта скобка функции');
      this.index += 1;
      if (fn.args !== 'variadic' && args.length !== fn.args) {
        throw new Error(`${name} принимает ${fn.args} аргумент`);
      }
      if (fn.args === 'variadic' && args.length < 1) throw new Error(`${name} нужен хотя бы один аргумент`);
      return fn.call(args);
    }
    if (name in CONSTANTS) return CONSTANTS[name] ?? NaN;
    throw new Error(`Неизвестное имя ${name}`);
  }
}

/** Safe arithmetic. No eval, no names except math functions and pi/e/tau. */
export function evaluateMath(expression: string): number {
  const input = expression.trim();
  if (!input) throw new Error('Пустое выражение');
  if (input.length > MAX_LENGTH) throw new Error('Выражение слишком длинное');
  return new MathParser(input).parse();
}
