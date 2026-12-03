// ddu source for choosing a tab's workspace directory (plugin.d/workspace-tab.rc.vim).
// Top level: every ghq repository plus params.extraRepos. Expanding a repository lists its
// linked worktrees (`git worktree list`) as children, so worktrees are gathered only on demand.
// Actions hand the chosen path to the Vim side, which owns what a workspace means.
import type { ActionArguments, Actions, Item } from "jsr:@shougo/ddu-vim@~11.0.0/types";
import { ActionFlags } from "jsr:@shougo/ddu-vim@~11.0.0/types";
import { BaseSource, type GatherArguments } from "jsr:@shougo/ddu-vim@~11.0.0/source";

type Params = {
  // Absolute paths of repositories outside ghq, listed after the ghq ones.
  extraRepos: string[];
};

type ActionData = {
  path: string;
};

async function run(cmd: string, args: string[]): Promise<string> {
  const { success, stdout } = await new Deno.Command(cmd, { args, stderr: "null" }).output();
  return success ? new TextDecoder().decode(stdout) : "";
}

function tilde(path: string): string {
  const home = Deno.env.get("HOME") ?? "";
  return home !== "" && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
}

function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() ?? path;
}

// Rows are listed newest first by the directory's own mtime (what `ls -lt` sorts by);
// a directory that cannot be stat'ed goes last.
async function newestFirst<T>(rows: T[], pathOf: (row: T) => string): Promise<T[]> {
  const mtimes = await Promise.all(rows.map((r) =>
    Deno.stat(pathOf(r)).then((s) => s.mtime?.getTime() ?? 0, () => 0)
  ));
  return rows.map((row, i) => ({ row, t: mtimes[i] })).sort((a, b) => b.t - a.t).map(({ row }) => row);
}

// Repositories inside `dirs`, searched again inside each one found.
// `git ls-files --others --exclude-standard` prints a nested repository as one "path/" line
// and stops there; it leaves out submodules (tracked) and what git ignores. Repositories that
// git ignores (a repository kept in .gitignore next to its docker setup) come from the second
// listing, which prints each ignored directory as one line without looking inside, so
// dependency checkouts under an ignored directory (SwiftPM's .build/checkouts) stay out.
// A worktree of a nested repository also prints a line, but its .git is a file and it is
// shown under its repository instead.
async function nestedRepos(dirs: string[]): Promise<string[]> {
  const found = (await Promise.all(dirs.map(async (dir) => {
    const outs = await Promise.all([
      run("git", ["-C", dir, "ls-files", "--others", "--exclude-standard"]),
      run("git", ["-C", dir, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory"]),
    ]);
    const paths = outs.join("\n").split("\n").filter((l) => l.endsWith("/")).map((l) => `${dir}/${l.slice(0, -1)}`);
    const isRepo = await Promise.all(paths.map((p) =>
      Deno.stat(`${p}/.git`).then((s) => s.isDirectory, () => false)
    ));
    return paths.filter((_, i) => isRepo[i]);
  }))).flat();
  return found.length === 0 ? [] : [...found, ...await nestedRepos(found)];
}

// `git worktree list --porcelain` prints one block per worktree, the main one first.
// A detached worktree has no "branch" line; it is shown by its directory name.
// A child's treePath is its repository's path segments plus one more, so ddu-ui-ff's
// collapseItem on a child finds the repository row as its parent and closes it.
async function worktrees(repo: string): Promise<Item<ActionData>[]> {
  const out = await run("git", ["-C", repo, "worktree", "list", "--porcelain"]);
  const items = out.split("\n\n").slice(1).flatMap((block) => {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) return [];
    const name = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? basename(path);
    return [{ word: `${name}  ${tilde(path)}`, action: { path }, treePath: [...repo.split("/"), path] }];
  });
  return newestFirst(items, (item) => item.action.path);
}

export class Source extends BaseSource<Params, ActionData> {
  // kind "file" only supplies a registered kind; the actions below replace its defaults.
  override kind = "file";

  override actions: Actions<Params> = {
    // Default action. actionParams.command === "tabnew" (<Leader>tt) opens a new tab first.
    workspace: ({ denops, items, actionParams }: ActionArguments<Params>) =>
      open(denops, items, (actionParams as { command?: string })?.command === "tabnew" ? "tab" : "current"),
    terminal: ({ denops, items }: ActionArguments<Params>) => open(denops, items, "terminal"),
  };

  override gather(
    { sourceParams, parent }: GatherArguments<Params>,
  ): ReadableStream<Item<ActionData>[]> {
    return new ReadableStream({
      async start(controller) {
        if (parent) {
          const path = (parent.action as ActionData).path;
          controller.enqueue(await worktrees(path));
        } else {
          const ghqRoots = (await run("ghq", ["root", "--all"])).split("\n").filter((r) => r !== "");
          const ghqPaths = (await run("ghq", ["list", "-p"])).split("\n").filter((p) => p !== "");
          // ghq also lists linked worktrees placed under its root (their .git is a file, not a
          // directory); they belong under their repository as children, not at the top level.
          const isRepo = await Promise.all(ghqPaths.map((p) =>
            Deno.stat(`${p}/.git`).then((s) => s.isDirectory, () => true)
          ));
          // ghq does not look inside a repository, so repositories nested in one are found
          // separately and shown at the top level as well. Worktrees are not searched: they
          // outnumber repositories several times and made the list slow to open.
          const repos = ghqPaths.filter((_, i) => isRepo[i]);
          const ghq = [...repos, ...await nestedRepos(repos)]
            .map((path) => {
              // owner/repo: the path relative to its ghq root without the host part.
              const root = ghqRoots.find((r) => path.startsWith(r + "/"));
              const rel = root ? path.slice(root.length + 1) : path;
              return { path, word: rel.split("/").slice(1).join("/") || rel };
            });
          const extra = sourceParams.extraRepos.map((path) => ({ path, word: tilde(path) }));
          const rows = await newestFirst([...ghq, ...extra], (r) => r.path);
          controller.enqueue(rows.map(({ path, word }) => ({
            word,
            action: { path },
            isTree: true,
            treePath: path,
          })));
        }
        controller.close();
      },
    });
  }

  override params(): Params {
    return { extraRepos: [] };
  }
}

async function open(
  denops: ActionArguments<Params>["denops"],
  items: ActionArguments<Params>["items"],
  mode: "current" | "tab" | "terminal",
): Promise<ActionFlags> {
  const path = (items[0]?.action as ActionData | undefined)?.path;
  if (path) {
    await denops.call("WorkspaceOpen", path, mode);
  }
  return ActionFlags.None;
}
