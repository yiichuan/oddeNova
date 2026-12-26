// The auth callback runs before React unmounts the old workspace. Rotate even
// on A → signed out → A so work started under an old login cannot resume.
let uid: string | null | undefined;
let lifetime = new AbortController();

export function changeImageOwner(next: string | null) {
  if (uid === next) return;
  const previous = lifetime;
  uid = next;
  lifetime = new AbortController();
  previous.abort();
}

export function imageOwner() {
  return { uid, signal: lifetime.signal };
}
export type ImageOwner = ReturnType<typeof imageOwner>;
