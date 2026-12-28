export function koreaTime(time: number) {
  return new Date(time + 9 * 3600000).toISOString().replace("Z", "+09:00");
}
