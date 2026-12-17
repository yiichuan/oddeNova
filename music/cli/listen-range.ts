export const defaultSeconds = 8;
// Keep tool audio close to the tested 160 KB payload. Multi-MB WAVs can
// disappear from the model input even when the shell exits successfully.
export const maxSeconds = 8;
export const maxEnd = 300;

export function listenRange(start: number, seconds: number) {
  if (!(start >= 0 && seconds >= 0.1 && seconds <= maxSeconds && start + seconds <= maxEnd))
    throw Error('试听起点不能为负，片段限 0.1–' + maxSeconds + ' 秒，结束时间不超过 ' + maxEnd + ' 秒');
  return start + seconds;
}
