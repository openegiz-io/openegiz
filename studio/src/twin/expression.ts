// Small, deterministic scalar language. No property access, assignment, scripts
// or implicit lookup outside the explicitly supplied variables.
type Env = ReadonlyMap<string, number>;
type Term = (env: Env) => number;
export type Problem = 'syntax' | 'undefined' | 'nonFinite' | 'tooComplex';
export class EquationError extends Error {
  constructor(
    readonly problem: Problem,
    readonly token = '',
  ) {
    super(problem);
  }
}
const functions = new Map<string, [number, (...args: number[]) => number]>([
  ['min', [2, Math.min]],
  ['max', [2, Math.max]],
  ['round', [1, Math.round]],
  ['abs', [1, Math.abs]],
  ['floor', [1, Math.floor]],
  ['ceil', [1, Math.ceil]],
  ['sqrt', [1, Math.sqrt]],
  ['clamp', [3, (x, lo, hi) => Math.min(hi, Math.max(lo, x))]],
]);
const physicalFunctions = new Map<string, [number, (...args: number[]) => number]>([
  ['sin', [1, Math.sin]],
  ['cos', [1, Math.cos]],
  ['tan', [1, Math.tan]],
  ['exp', [1, Math.exp]],
  ['log', [1, Math.log]],
]);
const ops = new Map<string, [number, (l: number, r: number) => number]>([
  ['==', [1, (a, b) => Number(a === b)]],
  ['!=', [1, (a, b) => Number(a !== b)]],
  ['<', [2, (a, b) => Number(a < b)]],
  ['>', [2, (a, b) => Number(a > b)]],
  ['<=', [2, (a, b) => Number(a <= b)]],
  ['>=', [2, (a, b) => Number(a >= b)]],
  ['+', [3, (a, b) => a + b]],
  ['-', [3, (a, b) => a - b]],
  ['*', [4, (a, b) => a * b]],
  ['/', [4, (a, b) => a / b]],
  ['%', [4, (a, b) => a % b]],
  ['^', [6, (a, b) => a ** b]],
]);
export const reserved = new Set(['base', 'n', 'visit', 'step', 't', 'prev', 'if', ...functions.keys()]);
export const continuousReserved = new Set([...reserved, ...physicalFunctions.keys()]);
export const identifier = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
export interface Equation {
  variables: ReadonlySet<string>;
  read: Term;
}
function finite(n: number) {
  if (!Number.isFinite(n)) throw new EquationError('nonFinite');
  return n;
}
export function compile(text: string, continuous = false): Equation {
  if (text.length > 256) throw new EquationError('tooComplex');
  const variables = new Set<string>();
  const tokens =
    text.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_]*|==|!=|>=|<=|[^\s]/g) ?? [];
  if (tokens.length > 128) throw new EquationError('tooComplex');
  let pos = 0;
  function take(expected: string) {
    if (tokens[pos] !== expected) throw new EquationError('syntax', tokens[pos] ?? expected);
    pos++;
  }
  function atom(): Term {
    const token = tokens[pos++];
    if (!token) throw new EquationError('syntax');
    if (token === '(') {
      const term = parse(0);
      take(')');
      return term;
    }
    if (token === '+' || token === '-') {
      const arg = parse(5);
      return token === '+' ? arg : (env) => -arg(env);
    }
    if (/^[0-9.]/.test(token)) {
      const n = Number(token);
      if (!Number.isFinite(n)) throw new EquationError('syntax', token);
      return () => n;
    }
    if (!identifier.test(token)) throw new EquationError('syntax', token);
    if (tokens[pos] === '(') {
      pos++;
      const args = [parse(0)];
      while (tokens[pos] === ',') {
        pos++;
        args.push(parse(0));
      }
      take(')');
      if (token === 'if' && args.length === 3) return (env) => (args[0](env) ? args[1](env) : args[2](env));
      const spec = functions.get(token) ?? (continuous ? physicalFunctions.get(token) : undefined);
      if (!spec || spec[0] !== args.length) throw new EquationError('syntax', token);
      return (env) => finite(spec[1](...args.map((a) => a(env))));
    }
    variables.add(token);
    return (env) => {
      const n = env.get(token);
      if (n === undefined) throw new EquationError('undefined', token);
      return finite(n);
    };
  }
  function parse(min: number): Term {
    let left = atom();
    while (pos < tokens.length) {
      const op = tokens[pos],
        fn = ops.get(op);
      if (!fn || fn[0] < min) break;
      pos++;
      const a = left,
        b = parse(op === '^' ? fn[0] : fn[0] + 1);
      left = (env) => finite(fn[1](a(env), b(env)));
    }
    return left;
  }
  const read = parse(0);
  if (pos !== tokens.length) throw new EquationError('syntax', tokens[pos]);
  return { variables, read };
}

export function renameVariable(source: string, from: string, to: string) {
  return source.replace(/\b[A-Za-z][A-Za-z0-9_]*\b/g, (key) => (key === from ? to : key));
}
