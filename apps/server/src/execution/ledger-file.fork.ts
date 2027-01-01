import { readJsonFile } from "../json-file";
import { UnreadableFileError } from "../json-file.fork";
import { ServiceError } from "../services/errors";

/** A runner record made while the ledger couldn't be read, with its time. */
export type HeldRecord = [id: string, backend: string, running: boolean, now: number];

/**
 * The spending ledger's file while another program may hold it. While it can't be read,
 * `RunnerLimits` writes nothing, holds its records here and starts no paid runner.
 */
export class LedgerFile {
  private unreadable: UnreadableFileError | null = null;
  private readonly held: HeldRecord[] = [];

  constructor(readonly file: string) {}

  get locked(): boolean {
    return this.unreadable !== null;
  }

  /**
   * The file's JSON (`{}` when it is missing) through `parse`, or `undefined` while locked. It
   * counts as unreadable until `parse` accepts it.
   */
  read<Value>(parse: (value: unknown) => Value): Value | undefined {
    try {
      const value = parse(readJsonFile(this.file) ?? {});
      this.unreadable = null;
      return value;
    } catch (error) {
      if (!(error instanceof UnreadableFileError)) throw error;
      this.unreadable = error;
      return undefined;
    }
  }

  hold(record: HeldRecord): void {
    this.held.push(record);
  }

  /**
   * Applies the held records in order. Each is applied before its write, so all of them are, even
   * when a write fails; the first error is thrown after.
   */
  replay(apply: (...record: HeldRecord) => void): void {
    let failure: unknown;
    for (const record of this.held.splice(0)) {
      try {
        apply(...record);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }

  /** Refuses a paid runner while the ledger can't be read; the message names the file. */
  refusePaid(kind: string): void {
    if (kind === "upstash-box" && this.unreadable)
      throw new ServiceError(503, "runner_usage_unreadable", this.unreadable.message);
  }
}
