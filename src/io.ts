// Talking to the human. Answers can also come from a file (one answer per line) for rehearsals and benchmarks.
import readline from "node:readline/promises";

let scripted: string[] | null = null;
let autoYes = false;

export function configureIo(answers: string[] | null, yes: boolean) {
  scripted = answers;
  autoYes = yes;
}

export type Answer = { text: string; by: "human" | "answers-file" | "auto" };

/** Ask one question. An empty answer means "accept what is proposed". */
export async function ask(question: string): Promise<Answer> {
  if (scripted && scripted.length) {
    const text = scripted.shift()!.trim();
    console.log(`${question}\n  > ${text || "(accepted)"}   [from answers file]`);
    return { text, by: "answers-file" };
  }
  if (autoYes) {
    console.log(`${question}\n  > (accepted automatically: --yes)`);
    return { text: "", by: "auto" };
  }
  if (!process.stdin.isTTY) throw new Error("A human answer is needed here. Run in a terminal, or pass --answers <file> or --yes.");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const text = (await rl.question(`${question}\n  > `)).trim();
  rl.close();
  return { text, by: "human" };
}
