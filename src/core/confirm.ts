/**
 * A refusal that the user may lift (Phase 20): a paid call that would go ahead
 * if a flag were passed (acceptSeam, confirmTypicalBody). The message reads as
 * the refusal always has, flag and all. Where the MCP client can ask the user
 * (elicitation), the server asks instead, and runs the call again with the flag
 * only on their yes; anywhere else nothing changes. Throw it only before
 * anything is sent or written.
 */
export class NeedsConfirmation extends Error {
  constructor(
    /** what's wrong, without the advice to pass the flag */
    readonly reason: string,
    /** the argument that lifts it */
    readonly flag: string,
    /** what to ask the user: a yes/no question */
    readonly question: string,
    /** the refusal's last words, after the reason (how to lift it by hand) */
    hint: string
  ) {
    super(`${reason} ${hint}`);
    this.name = 'NeedsConfirmation';
  }
}
