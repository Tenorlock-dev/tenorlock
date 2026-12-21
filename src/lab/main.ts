// Production entry point of the holder lab Worker: the Worker of src/lab/worker.ts with the real signer recovery.
// Every other dependency (RPC, Turnstile, clock, logs) uses the Worker's defaults.
import { createLabWorker } from './worker.ts'
import { nobleVerifier } from './signature.ts'

export default createLabWorker({verifier: nobleVerifier})
