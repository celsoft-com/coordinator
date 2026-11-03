declare module 'mock:state' {
	const state: import('../src/lib/view').PageState;
	export default state;
}
declare module 'mock:answers' {
	const answer: (path: string, body: any) => Promise<unknown> | unknown;
	export default answer;
}
