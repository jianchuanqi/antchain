// Internal signal from the offline ledger. A generic failure says nothing
// about whether a command was recorded.
export class RecordedIssuanceConflict extends Error {
  constructor(readonly recordedExpiryMs: number) {
    super("Conflicting issuance for this task");
  }
}
