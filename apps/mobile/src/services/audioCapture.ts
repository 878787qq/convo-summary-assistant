import { Audio } from 'expo-av';
import * as FileSystem from 'expo-file-system';

export interface CaptureResult {
  uri: string;
  name: string;
}

let currentRecording: Audio.Recording | null = null;

export async function requestMicPermission(): Promise<boolean> {
  const permission = await Audio.requestPermissionsAsync();
  return permission.granted;
}

export async function startRecording(): Promise<void> {
  const granted = await requestMicPermission();
  if (!granted) {
    console.error('麦克风权限未授予');
    return;
  }
  await Audio.setAudioModeAsync({
    allowsRecordingIOS: true,
    playsInSilentModeIOS: true
  });
  const recording = new Audio.Recording();
  await recording.prepareToRecordAsync(Audio.RecordingOptionsPresets.HIGH_QUALITY);
  await recording.startAsync();
  currentRecording = recording;
}

export async function stopRecording(title: string): Promise<CaptureResult | null> {
  const recording = currentRecording;
  if (!recording) return null;
  await recording.stopAndUnloadAsync();
  currentRecording = null;
  const sourceUri = recording.getURI() || '';
  const targetUri = `${FileSystem.documentDirectory}convo_${Date.now()}.m4a`;
  if (sourceUri && sourceUri !== targetUri) {
    await FileSystem.copyAsync({ from: sourceUri, to: targetUri });
  }
  return { uri: targetUri, name: `${title || '现场沟通'}.m4a` };
}

export function isRecording(): boolean {
  return currentRecording !== null;
}
