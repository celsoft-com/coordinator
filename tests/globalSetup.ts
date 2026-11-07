import { sweepCrashDumps } from './crashDumps';

/** Notes when the run starts, and once every browser has closed, sweeps up the crash dumps its headless Chrome wrote. */
export default function globalSetup(): () => void {
	const started = Date.now();
	return () => {
		sweepCrashDumps(started);
	};
}
