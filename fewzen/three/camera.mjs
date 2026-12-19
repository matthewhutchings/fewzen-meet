// Absolute time keeps the dolly and tracking continuous across resumable takes.
export function cameraPath(t, followCamera = true) {
  const azimuth = 14 * Math.sin(t * 0.3 - 0.88) + 2 * Math.sin(t * 0.124)
  const elevation = 1.1 * Math.sin(t * 0.248 + 0.56)
  const zoom = 1.075 - 0.066 * Math.cos(t * 0.35) + 0.012 * Math.sin(t * 0.123)
  // The eyes lead the head slightly as the camera changes direction.
  const turn = followCamera
    ? 0.84 * (14 * Math.sin((t - 0.1) * 0.3 - 0.88) + 2 * Math.sin((t - 0.1) * 0.124))
    : 0
  return {
    azimuth,
    elevation,
    zoom,
    turn,
    pan: 0.071 * Math.sin(t * 0.3 - 0.88),
    gazeX: followCamera ? (azimuth - turn) * 0.104 : 0,
    gazeY: followCamera ? -elevation * 0.1 : 0,
  }
}
