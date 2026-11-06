/** The plan for GitHub logins: Sign in to GitHub answers with the one-time code, as the server will, keeping the dialog open. */
export default async function answer(path: string, body: { type?: string; body?: Record<string, unknown> }): Promise<unknown> {
	if (path === 'act' && body.type === 'login_set' && body.body?.login === '+sign-in')
		return { info: 'Open github.com/login/device and enter WDJB-MJHT. Once you approve it there, save again: the bus shows the login GitHub gave, for you to confirm.' };
	return undefined;
}
