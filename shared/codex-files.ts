// Project resources shared by the agent sandbox and the local file browser.
export const agentTools = 'node_modules/.nova-agent';
export const agentKnowledge = 'node_modules/.nova-knowledge';
export const agentSamples = 'public/sample-annotations';
export const sampleFiles = ['catalog.json', 'genres.json', 'guide.json'];

// The same account-scoped identity is used for creation, reads and deletion.
export function codexSessionId(owner: string | undefined, id: string) {
  return JSON.stringify([owner ?? 'guest', id]);
}
