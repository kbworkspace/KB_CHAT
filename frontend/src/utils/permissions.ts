/**
 * Contextual browser permissions.
 *
 * Kronizen must ask only for the capability the user just chose:
 * microphone for voice, camera for a photo, camera + microphone for a
 * video note/video call, and location only for a location action.
 * Nothing here runs on chat load.
 */

export type MediaPermissionKind = 'microphone' | 'camera' | 'camera-microphone'

export class PermissionFlowError extends Error {
  code: 'insecure' | 'unsupported' | 'denied' | 'no-device' | 'busy' | 'unavailable' | 'timeout' | 'unknown'

  constructor(code: PermissionFlowError['code'], message: string) {
    super(message)
    this.name = 'PermissionFlowError'
    this.code = code
  }
}

function isSecureContext(): boolean {
  try {
    return typeof window === 'undefined' || window.isSecureContext !== false
  } catch {
    return true
  }
}

export function mediaConstraints(
  kind: MediaPermissionKind,
  video: MediaTrackConstraints | boolean = true,
): MediaStreamConstraints {
  if (kind === 'microphone') return { audio: true, video: false }
  if (kind === 'camera') return { audio: false, video }
  return { audio: true, video }
}

function mediaLabel(kind: MediaPermissionKind): string {
  if (kind === 'microphone') return 'Microphone'
  if (kind === 'camera') return 'Camera'
  return 'Camera and microphone'
}

export function mediaPermissionError(error: unknown, kind: MediaPermissionKind): PermissionFlowError {
  if (error instanceof PermissionFlowError) return error
  const name = (error as { name?: string } | null)?.name || ''
  const label = mediaLabel(kind)
  if (!isSecureContext() || name === 'SecurityError') {
    return new PermissionFlowError(
      'insecure',
      `${label} needs a secure HTTPS connection. Open Kronizen over HTTPS, then try again.`,
    )
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return new PermissionFlowError(
      'denied',
      `${label} access was blocked. Allow ${kind === 'camera-microphone' ? 'camera and microphone' : kind} for Kronizen in your browser or app settings, then tap Try again.`,
    )
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return new PermissionFlowError(
      'no-device',
      kind === 'microphone'
        ? 'No microphone was found on this device.'
        : kind === 'camera'
          ? 'No usable camera was found on this device.'
          : 'No usable camera or microphone was found on this device.',
    )
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return new PermissionFlowError(
      'busy',
      `${label} is busy in another app or tab. Close it, then tap Try again.`,
    )
  }
  const message = (error as { message?: string } | null)?.message
  return new PermissionFlowError('unknown', message || `${label} is unavailable. Tap Try again.`)
}

export async function requestMediaStream(
  kind: MediaPermissionKind,
  video: MediaTrackConstraints | boolean = true,
): Promise<MediaStream> {
  if (!isSecureContext()) {
    throw mediaPermissionError({ name: 'SecurityError' }, kind)
  }
  const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  if (!mediaDevices?.getUserMedia) {
    throw new PermissionFlowError(
      'unsupported',
      `${mediaLabel(kind)} is not supported in this browser. Try a current browser or the Kronizen app.`,
    )
  }
  try {
    return await mediaDevices.getUserMedia(mediaConstraints(kind, video))
  } catch (error) {
    throw mediaPermissionError(error, kind)
  }
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop()
    } catch {
      /* already stopped */
    }
  })
}

export function geolocationPermissionError(error: unknown, purpose = 'share your location'): PermissionFlowError {
  if (error instanceof PermissionFlowError) return error
  const code = (error as { code?: number } | null)?.code
  if (!isSecureContext()) {
    return new PermissionFlowError(
      'insecure',
      'Location needs a secure HTTPS connection. Open Kronizen over HTTPS, then try again.',
    )
  }
  if (code === 1) {
    return new PermissionFlowError(
      'denied',
      `Location access was blocked. Allow location for Kronizen in your browser or app settings to ${purpose}, then tap Try again.`,
    )
  }
  if (code === 2) {
    return new PermissionFlowError(
      'unavailable',
      'Your location is unavailable right now. Turn on device location/GPS, then tap Try again.',
    )
  }
  if (code === 3) {
    return new PermissionFlowError(
      'timeout',
      'Finding your location timed out. Move to a clearer signal and tap Try again.',
    )
  }
  return new PermissionFlowError('unknown', 'Location is unavailable. Tap Try again.')
}

export function requestCurrentPosition(
  purpose = 'share your location',
  options: PositionOptions = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
): Promise<GeolocationPosition> {
  if (!isSecureContext()) {
    return Promise.reject(geolocationPermissionError(null, purpose))
  }
  if (typeof navigator === 'undefined' || !('geolocation' in navigator) || !navigator.geolocation) {
    return Promise.reject(
      new PermissionFlowError(
        'unsupported',
        'Location is not supported in this browser. Try a current browser or the Kronizen app.',
      ),
    )
  }
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      resolve,
      (error) => reject(geolocationPermissionError(error, purpose)),
      options,
    )
  })
}
