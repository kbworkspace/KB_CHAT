import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const root = resolve(__dirname, '../../../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

describe('permission root-cause contracts', () => {
  it('allows only Kronizen itself to prompt for camera, microphone and location', () => {
    const backend = read('backend/app/main.py')
    expect(backend).toContain('camera=(self), microphone=(self), geolocation=(self)')
    expect(backend).not.toContain('camera=()')
    expect(backend).not.toContain('geolocation=()')
    expect(backend).not.toContain('camera=*')
    expect(backend).not.toContain('geolocation=*')
  })

  it('declares Android runtime permissions without requiring hardware', () => {
    const manifest = read('frontend/android/app/src/main/AndroidManifest.xml')
    for (const permission of [
      'RECORD_AUDIO',
      'CAMERA',
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      'POST_NOTIFICATIONS',
    ]) {
      expect(manifest).toContain(permission)
    }
    expect(manifest).toContain('android.hardware.location.gps" android:required="false"')
  })

  it('keeps each chat action contextual', () => {
    expect(read('frontend/src/components/CameraModal.tsx')).toContain("requestMediaStream('camera'")
    expect(read('frontend/src/components/VoiceRecorder.tsx')).toContain("requestMediaStream('microphone')")
    expect(read('frontend/src/components/VideoNoteRecorder.tsx')).toContain("requestMediaStream('camera-microphone'")
    expect(read('frontend/src/components/MessageComposer.tsx')).toContain("requestCurrentPosition('share your live location')")
  })

  it('does not request incoming-call media before Accept', () => {
    const call = read('frontend/src/components/CallModal.tsx')
    expect(call).toContain('if (!open || !hasAccepted || setupDoneRef.current) return')
    expect(call).toContain('Accept to join — Kronizen will then ask for')
  })

  it('does not prompt for native notifications on chat load unless opted in', () => {
    expect(read('frontend/src/pages/ChatPage.tsx')).toContain(
      'initNativePush({ requestPermission: wantPush })',
    )
    expect(read('frontend/src/utils/push.ts')).toContain(
      "perm?.receive === 'prompt' && opts?.requestPermission",
    )
  })

  it('gallery/file pickers do not call permission APIs', () => {
    const composer = read('frontend/src/components/MessageComposer.tsx')
    const fileInput = composer.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? ''
    expect(fileInput).not.toContain('getUserMedia')
    expect(fileInput).not.toContain('geolocation')
    expect(read('frontend/src/components/StatusPanel.tsx')).not.toContain('getUserMedia')
  })
})
