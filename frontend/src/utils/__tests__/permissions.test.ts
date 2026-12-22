import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  geolocationPermissionError,
  mediaConstraints,
  mediaPermissionError,
  requestCurrentPosition,
  requestMediaStream,
} from '../permissions'

const originalMediaDevices = navigator.mediaDevices
const originalGeolocation = navigator.geolocation

afterEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: originalMediaDevices,
  })
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: originalGeolocation,
  })
  vi.restoreAllMocks()
})

describe('contextual permission constraints', () => {
  it('asks microphone only for voice', () => {
    expect(mediaConstraints('microphone')).toEqual({ audio: true, video: false })
  })

  it('asks camera only for a photo', () => {
    expect(mediaConstraints('camera', { facingMode: 'environment' })).toEqual({
      audio: false,
      video: { facingMode: 'environment' },
    })
  })

  it('asks camera and microphone only for video with sound', () => {
    expect(mediaConstraints('camera-microphone', true)).toEqual({ audio: true, video: true })
  })

  it('passes the exact contextual constraints to getUserMedia', async () => {
    const stream = { getTracks: () => [] } as unknown as MediaStream
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })

    await requestMediaStream('camera', { facingMode: 'user' })
    expect(getUserMedia).toHaveBeenCalledWith({ audio: false, video: { facingMode: 'user' } })

    await requestMediaStream('microphone')
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: true, video: false })
  })
})

describe('permission error mapping', () => {
  it('explains blocked camera without blaming microphone/location', () => {
    const error = mediaPermissionError({ name: 'NotAllowedError' }, 'camera')
    expect(error.code).toBe('denied')
    expect(error.message).toContain('Allow camera for Kronizen')
    expect(error.message).not.toContain('location')
  })

  it('distinguishes no device and busy device', () => {
    expect(mediaPermissionError({ name: 'NotFoundError' }, 'microphone').code).toBe('no-device')
    expect(mediaPermissionError({ name: 'NotReadableError' }, 'camera-microphone').code).toBe('busy')
  })

  it('maps geolocation denied/unavailable/timeout separately', () => {
    expect(geolocationPermissionError({ code: 1 }, 'share live location').code).toBe('denied')
    expect(geolocationPermissionError({ code: 2 }).code).toBe('unavailable')
    expect(geolocationPermissionError({ code: 3 }).code).toBe('timeout')
    expect(geolocationPermissionError({ code: 1 }, 'share live location').message).toContain(
      'Allow location for Kronizen',
    )
  })

  it('requests current position with explicit accuracy/timeout options', async () => {
    const position = { coords: { latitude: 1, longitude: 2, accuracy: 3 } }
    const getCurrentPosition = vi.fn((success) => success(position))
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition },
    })

    await expect(requestCurrentPosition('share your live location')).resolves.toBe(position)
    expect(getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  })
})
