import { Command, CommanderError } from "commander";
import { registerAuth } from "./commands/auth.js";
import { registerExtract } from "./commands/extract.js";
import { registerInit } from "./commands/init.js";
import { registerManage } from "./commands/manage.js";
import { registerTranslate } from "./commands/translate.js";
import { EXIT, toCliError } from "./errors.js";
import { configureUi, isJson, ui } from "./ui.js";
import { VERSION } from "./version.js";

export function buildProgram(): Command {
  const program = new Command();
  program
    .name("generic-translation")
    .description("Extract, translate, and ship your app's strings with Generic Translation.")
    .version(VERSION, "-v, --version")
    .option("--no-color", "disable colored output")
    .option("--quiet", "only print errors")
    .configureOutput({ writeOut: (s) => ui.writeOut(s), writeErr: (s) => ui.writeErr(s) })
    .showSuggestionAfterError()
    .showHelpAfterError("(run with --help for usage)")
    .addHelpText(
      "after",
      `
Auth is resolved in this order: --api-key, GENERIC_TRANSLATION_API_KEY (shell, .env.local, .env), \`generic-translation login\` session.

Typical use:
  $ generic-translation init                 set up generic-translation.config.json and credentials
  $ generic-translation translate            extract + translate + write public/_generic-translation/<locale>.json
  $ generic-translation validate             lint messages in CI

Docs: https://generic-translation.pages.dev`,
    );

  program.hook("preAction", (_root, action) => {
    const opts = action.optsWithGlobals() as { json?: boolean; color?: boolean; quiet?: boolean };
    const patch: Parameters<typeof configureUi>[0] = {};
    if (opts.json) patch.json = true;
    if (opts.quiet) patch.quiet = true;
    if (opts.color === false || process.env.NO_COLOR) patch.color = false;
    configureUi(patch);
  });

  registerInit(program);
  registerAuth(program);
  registerExtract(program);
  registerTranslate(program);
  registerManage(program);
  return program;
}

/**
 * Run the CLI with user arguments (no `node script` prefix). Returns the exit code instead of
 * exiting, so it can be embedded and tested.
 */
export async function run(argv: string[]): Promise<number> {
  const program = buildProgram();
  // exitOverride is not inherited by commands that already exist, so apply it to every level;
  // otherwise subcommand usage errors call process.exit(1) instead of returning EXIT.USAGE.
  const override = (cmd: Command): void => {
    cmd.exitOverride();
    for (const sub of cmd.commands) override(sub);
  };
  override(program);
  try {
    await program.parseAsync(argv, { from: "user" });
    return EXIT.OK;
  } catch (err) {
    if (err instanceof CommanderError) {
      // --help / --version succeed; help shown because a (sub)command is missing is a usage error.
      return err.exitCode === 0 ? EXIT.OK : EXIT.USAGE;
    }
    const cliError = toCliError(err);
    ui.error(cliError.message);
    if (cliError.hint) ui.hint(cliError.hint);
    if (isJson() && !cliError.jsonReported) {
      const details = typeof (err as { toJSON?: unknown }).toJSON === "function" ? { diagnostics: (err as { toJSON(): unknown }).toJSON() } : {};
      ui.raw(JSON.stringify({ ok: false, error: { message: cliError.message, code: cliError.code ?? "error", hint: cliError.hint ?? null }, ...details }, null, 2));
    }
    return cliError.exitCode;
  }
}
