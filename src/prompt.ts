import readline from "node:readline";
import { CliError, EXIT } from "./errors.js";
import { c } from "./ui.js";

export function canPrompt(): boolean {
  return Boolean(process.stdin.isTTY) && Boolean(process.stderr.isTTY) && !process.env.CI;
}

function requireTty(what: string): void {
  if (!canPrompt()) {
    throw new CliError(`Cannot prompt for ${what} in a non-interactive shell.`, {
      exitCode: EXIT.USAGE,
      hint: "Pass the value as a flag, or use --yes to accept defaults.",
    });
  }
}

export async function ask(question: string, opts: { default?: string; what?: string } = {}): Promise<string> {
  requireTty(opts.what ?? question);
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const suffix = opts.default ? c.dim(` (${opts.default})`) : "";
  try {
    const answer = await new Promise<string>((resolve) => rl.question(`${c.cyan("?")} ${question}${suffix} `, resolve));
    return answer.trim() || opts.default || "";
  } finally {
    rl.close();
  }
}

export async function confirm(question: string, defaultValue = true): Promise<boolean> {
  const answer = (await ask(`${question} ${c.dim(defaultValue ? "[Y/n]" : "[y/N]")}`, { what: question })).toLowerCase();
  if (!answer) return defaultValue;
  return answer === "y" || answer === "yes";
}

export async function select<T>(question: string, choices: { label: string; value: T }[], defaultIndex = 0): Promise<T> {
  requireTty(question);
  process.stderr.write(`${c.cyan("?")} ${question}\n`);
  choices.forEach((choice, i) => process.stderr.write(`  ${c.dim(`${i + 1})`)} ${choice.label}\n`));
  for (;;) {
    const answer = await ask("Choose a number", { default: String(defaultIndex + 1) });
    const index = Number.parseInt(answer, 10) - 1;
    const picked = choices[index];
    if (picked) return picked.value;
    process.stderr.write(c.yellow(`  Enter a number between 1 and ${choices.length}.\n`));
  }
}

/** Read a secret without echoing it. */
export async function askSecret(question: string): Promise<string> {
  requireTty(question);
  const stdin = process.stdin;
  process.stderr.write(`${c.cyan("?")} ${question} `);
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (fn: () => void) => {
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      fn();
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return finish(() => resolve(value));
        if (ch === "\u0003") return finish(() => reject(new CliError("Cancelled.", { exitCode: EXIT.FAILURE })));
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stderr.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          process.stderr.write("*");
        }
      }
    };
    stdin.on("data", onData);
  });
}
