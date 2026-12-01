import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { createId } from '@convo/shared';
import ConsentSheet from '../components/ConsentSheet';
import { isRecording, startRecording, stopRecording } from '../services/audioCapture';
import { sendCapture } from '../services/hubClient';
import { enqueueTask, listTasks, markTaskSynced, type CaptureTask } from '../services/offlineQueue';

export default function CaptureScreen() {
  const [consentVisible, setConsentVisible] = useState(false);
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState('等待采集');
  const [tasks, setTasks] = useState<CaptureTask[]>(listTasks());

  const beginRecording = () => {
    setConsentVisible(false);
    setStatus('录音进行中，请保持应用在前台');
    startRecording()
      .then(() => setRecording(isRecording()))
      .catch(() => setStatus('录音启动失败，请检查麦克风权限'));
  };

  const finishRecording = () => {
    stopRecording('现场沟通')
      .then((result) => {
        setRecording(false);
        if (!result) {
          setStatus('没有可保存的录音');
          return;
        }
        const task: CaptureTask = {
          id: createId('task'),
          title: result.name,
          uri: result.uri,
          createdAt: new Date().toISOString(),
          status: 'queued'
        };
        setTasks(enqueueTask(task));
        setStatus('录音已保存，正在加密同步');
        void sendCapture(task).then(() => setTasks(markTaskSynced(task.id)));
      })
      .catch(() => setStatus('录音保存失败，请重试'));
  };

  const handlePress = () => {
    if (recording) {
      finishRecording();
      return;
    }
    setConsentVisible(true);
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.eyebrow}>CAPTURE</Text>
        <Text style={styles.title}>采集一段对话</Text>
        <Text style={styles.subtitle}>手机只负责录音与导入，重处理交给你的桌面枢纽。</Text>

        <View style={styles.card}>
          <Pressable
            style={[styles.recordButton, recording && styles.recordButtonActive]}
            onPress={handlePress}
            accessibilityRole="button"
            accessibilityLabel={recording ? '停止录音' : '开始录音'}
          >
            <Text style={styles.recordGlyph}>{recording ? '■' : '◎'}</Text>
            <Text style={styles.recordText}>{recording ? '停止录音' : '开始录音'}</Text>
          </Pressable>
          <Text style={styles.status}>{status}</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>同步队列</Text>
          {tasks.length === 0 && <Text style={styles.empty}>暂无任务。录音后会先在本机排队，再加密同步。</Text>}
          {tasks.map((task) => (
            <View key={task.id} style={styles.taskRow}>
              <View style={styles.taskInfo}>
                <Text style={styles.taskTitle} numberOfLines={1}>{task.title}</Text>
                <Text style={styles.taskMeta}>{task.status === 'synced' ? '已同步到枢纽' : '等待同步'}</Text>
              </View>
              <View style={[styles.dot, task.status === 'synced' && styles.dotDone]} />
            </View>
          ))}
        </View>
      </ScrollView>
      <ConsentSheet
        visible={consentVisible}
        title="即将开始录音，请确认对话方已知晓并同意。"
        onCancel={() => setConsentVisible(false)}
        onConfirm={beginRecording}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F7FB' },
  content: { padding: 20, paddingBottom: 120 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 2, color: '#4F6BFF' },
  title: { marginTop: 8, fontSize: 24, fontWeight: '600', color: '#1F2937' },
  subtitle: { marginTop: 8, fontSize: 14, lineHeight: 21, color: '#4B5563' },
  card: { marginTop: 20, borderRadius: 22, padding: 18, backgroundColor: '#FFFFFF', shadowColor: '#4F6BFF', shadowOpacity: 0.08, shadowRadius: 18, elevation: 4 },
  recordButton: { minHeight: 132, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: '#EEF1FF' },
  recordButtonActive: { backgroundColor: '#FCEAEC' },
  recordGlyph: { fontSize: 34, color: '#4F6BFF' },
  recordText: { marginTop: 10, fontSize: 16, fontWeight: '600', color: '#1F2937' },
  status: { marginTop: 14, textAlign: 'center', fontSize: 12, color: '#9CA3AF' },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#1F2937' },
  empty: { marginTop: 10, fontSize: 12, lineHeight: 18, color: '#9CA3AF' },
  taskRow: { marginTop: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 14, padding: 12, backgroundColor: '#F6F7FB' },
  taskInfo: { flex: 1 },
  taskTitle: { fontSize: 13, fontWeight: '500', color: '#1F2937' },
  taskMeta: { marginTop: 4, fontSize: 11, color: '#9CA3AF' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#F59E0B' },
  dotDone: { backgroundColor: '#16A34A' }
});
