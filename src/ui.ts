import pc from "picocolors";

type Writer = (chunk: string) => void;

interface UiState {
  json: boolean;
  quiet: boolean;
  out: Writer;
  err: Writer;
  /** Whether live (redrawn) output is allowed on the human stream. */
  interactive: boolean;
  color: boolean;
}

const isCI = () => Boolean(process.env.CI) || process.env.TERM === "dumb";

const state: UiState = {
  json: false,
  quiet: false,
  out: (s) => void process.stdout.write(s),
  err: (s) => void process.stderr.write(s),
  interactive: Boolean(process.stderr.isTTY) && !isCI(),
  color: pc.isColorSupported,
};

export function configureUi(opts: Partial<UiState>): void {
  Object.assign(state, opts);
}

/** Restore defaults (used by tests). */
export function resetUi(): void {
  state.json = false;
  state.quiet = false;
  state.out = (s) => void process.stdout.write(s);
  state.err = (s) => void process.stderr.write(s);
  state.interactive = Boolean(process.stderr.isTTY) && !isCI();
  state.color = pc.isColorSupported;
}

export function isJson(): boolean {
  return state.json;
}

export function isInteractive(): boolean {
  return state.interactive && !state.json && !state.quiet;
}

const colors = pc.createColors(true);
const plain = pc.createColors(false);
/** Color helpers that respect the current color setting. */
export const c = new Proxy(colors, {
  get(_target, prop: keyof typeof colors) {
    return (state.color ? colors : plain)[prop];
  },
}) as typeof colors;

/**
 * Human-readable output. In --json mode it is routed to stderr so stdout stays
 * machine-parseable.
 */
function human(line: string): void {
  if (state.quiet) return;
  if (state.json) state.err(line + "\n");
  else state.out(line + "\n");
}

export const ui = {
  /** Plain line on the human stream. */
  log(line = ""): void {
    human(line);
  },
  info(line: string): void {
    human(`${c.cyan("i")} ${line}`);
  },
  success(line: string): void {
    human(`${c.green("✔")} ${line}`);
  },
  warn(line: string): void {
    if (state.quiet && !state.json) return;
    state.err(`${c.yellow("!")} ${line}\n`);
  },
  error(line: string): void {
    state.err(`${c.red("✖")} ${line}\n`);
  },
  /** Follow-up advice under an error. */
  hint(line: string): void {
    state.err(`  ${c.dim(line)}\n`);
  },
  dim(line: string): void {
    human(c.dim(line));
  },
  heading(line: string): void {
    human(c.bold(line));
  },
  /** Raw data on stdout regardless of mode (e.g. `generic-translation api`). */
  raw(text: string): void {
    state.out(text.endsWith("\n") ? text : text + "\n");
  },
  /** Unmodified text on stdout / stderr (commander's help and parse errors). */
  writeOut(text: string): void {
    state.out(text);
  },
  writeErr(text: string): void {
    state.err(text);
  },
  /** Final machine output: printed only in --json mode. */
  json(value: unknown): void {
    if (state.json) state.out(JSON.stringify(value, null, 2) + "\n");
  },
  table(rows: string[][], opts: { head?: string[] } = {}): void {
    const all = opts.head ? [opts.head, ...rows] : rows;
    if (all.length === 0) return;
    const widths: number[] = [];
    for (const row of all) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, visibleLength(cell))));
    all.forEach((row, index) => {
      const line = row
        .map((cell, i) => cell + " ".repeat(Math.max(0, (widths[i] ?? 0) - visibleLength(cell))))
        .join("  ")
        .trimEnd();
      human(opts.head && index === 0 ? c.dim(line) : line);
    });
  },
};

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
function visibleLength(text: string): number {
  return text.replace(ANSI, "").length;
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface Spinner {
  update(text: string): void;
  succeed(text?: string): void;
  fail(text?: string): void;
  stop(): void;
}

/** A spinner on TTYs; plain start/finish lines in CI, pipes and --json mode. */
export function spinner(text: string): Spinner {
  let current = text;
  if (!isInteractive()) {
    if (!state.quiet) human(`${c.dim("…")} ${current}`);
    return {
      update(t) {
        current = t;
      },
      succeed(t) {
        ui.success(t ?? current);
      },
      fail(t) {
        ui.error(t ?? current);
      },
      stop() {},
    };
  }
  let frame = 0;
  const draw = () => state.err(`\r\u001b[2K${c.cyan(FRAMES[frame++ % FRAMES.length]!)} ${current}`);
  draw();
  const timer = setInterval(draw, 80);
  timer.unref?.();
  const clear = () => {
    clearInterval(timer);
    state.err("\r\u001b[2K");
  };
  return {
    update(t) {
      current = t;
    },
    succeed(t) {
      clear();
      ui.success(t ?? current);
    },
    fail(t) {
      clear();
      ui.error(t ?? current);
    },
    stop() {
      clear();
    },
  };
}

export interface Progress {
  update(completed: number, total: number, note?: string): void;
  done(text?: string): void;
  fail(text?: string): void;
}

/** A progress bar on TTYs; one line per ~25% step elsewhere. */
export function progress(label: string): Progress {
  const width = 24;
  let lastStep = -1;
  let drawn = false;
  const render = (completed: number, total: number, note?: string) => {
    const ratio = total > 0 ? Math.min(1, completed / total) : 0;
    const filled = Math.round(ratio * width);
    const bar = c.green("█".repeat(filled)) + c.dim("░".repeat(width - filled));
    const pct = `${Math.round(ratio * 100)}%`.padStart(4);
    return `${label} ${bar} ${pct} ${c.dim(`${completed}/${total}`)}${note ? " " + c.dim(note) : ""}`;
  };
  const clear = () => {
    if (drawn) state.err("\r\u001b[2K");
    drawn = false;
  };
  return {
    update(completed, total, note) {
      if (isInteractive()) {
        state.err(`\r\u001b[2K${render(completed, total, note)}`);
        drawn = true;
        return;
      }
      const step = total > 0 ? Math.floor((completed / total) * 4) : 0;
      if (step !== lastStep) {
        lastStep = step;
        human(`${c.dim("…")} ${label} ${completed}/${total}${note ? ` ${note}` : ""}`);
      }
    },
    done(text) {
      clear();
      if (text) ui.success(text);
    },
    fail(text) {
      clear();
      if (text) ui.error(text);
    },
  };
}

export function plural(count: number, one: string, many = one + "s"): string {
  return `${count} ${count === 1 ? one : many}`;
}
