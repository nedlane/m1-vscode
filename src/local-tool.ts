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
      (error, stdout, stderr) => {
        if (error && !(acceptDifferences && error.code === 1)) {
          reject(new Error(stderr.toString().trim() || error.message));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}
