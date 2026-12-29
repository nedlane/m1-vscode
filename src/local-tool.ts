import { execFile } from "child_process";

/** Raw bytes matter for Git blobs, which can contain Windows-1252 XML. */
export function runLocal(
  command: string,
  args: string[],
  cwd: string,
  acceptDifferences = false,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd,
        encoding: "buffer",
        maxBuffer: Infinity,
        windowsHide: true,
        env:
          command === "git"
            ? {
                ...process.env,
                GIT_NO_LAZY_FETCH: "1",
                GIT_TERMINAL_PROMPT: "0",
              }
            : process.env,
      },
      (error, stdout) => {
        if (error && !(acceptDifferences && error.code === 1)) {
          // Both stderr and Node's error message can contain project data.
          reject(
            new Error(
              command === "git"
                ? "Git could not read the selected revision or files."
                : "m1-project could not compare the selected files.",
            ),
          );
        } else {
          resolve(stdout);
        }
      },
    );
  });
}
