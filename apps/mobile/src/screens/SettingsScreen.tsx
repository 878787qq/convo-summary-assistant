import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

function SwitchRow({ label, detail, value, onChange }: { label: string; detail: string; value: boolean; onChange: (next: boolean) => void }) {
  return (
    <Pressable style={styles.row} onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityValue={{ text: value ? '开启' : '关闭' }}>
      <View style={styles.rowText}>
        <Text style={styles.rowTitle}>{label}</Text>
        <Text style={styles.rowDetail}>{detail}</Text>
      </View>
      <View style={[styles.switch, value && styles.switchOn]}>
        <View style={[styles.knob, value && styles.knobOn]} />
      </View>
    </Pressable>
  );
}

export default function SettingsScreen() {
  const [localOnly, setLocalOnly] = useState(true);
  const [redact, setRedact] = useState(true);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>SETTINGS</Text>
      <Text style={styles.title}>隐私与连接</Text>

      <View style={styles.card}>
        <SwitchRow
          label="仅本地采集"
          detail="手机不下载模型，只上传采集任务到桌面枢纽"
          value={localOnly}
          onChange={setLocalOnly}
        />
        <SwitchRow
          label="脱敏预览"
          detail="展示时隐藏手机号、身份证号与卡号"
          value={redact}
          onChange={setRedact}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>连接状态</Text>
        <Text style={styles.detail}>桌面枢纽：同一局域网可发现</Text>
        <Text style={styles.detail}>跨网同步：需开启端到端加密中继</Text>
        <Text style={styles.detail}>云端模型：默认关闭，需单独授权</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>合规提示</Text>
        <Text style={styles.detail}>
          仅在本人主动触发时录音，并确保对话方已知晓。不会静默监听、不会自动发送消息。
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F7FB' },
  content: { padding: 20, paddingBottom: 120 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 2, color: '#4F6BFF' },
  title: { marginTop: 8, marginBottom: 18, fontSize: 23, fontWeight: '600', color: '#1F2937' },
  card: { marginBottom: 16, borderRadius: 20, padding: 16, backgroundColor: '#FFFFFF', shadowColor: '#4F6BFF', shadowOpacity: 0.06, shadowRadius: 16, elevation: 3 },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: '#F1F2F6' },
  rowText: { flex: 1, paddingRight: 12 },
  rowTitle: { fontSize: 14, fontWeight: '600', color: '#1F2937' },
  rowDetail: { marginTop: 4, fontSize: 11, lineHeight: 16, color: '#9CA3AF' },
  switch: { width: 44, height: 26, borderRadius: 13, justifyContent: 'center', padding: 3, backgroundColor: '#D1D5DB' },
  switchOn: { backgroundColor: '#4F6BFF' },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#FFFFFF' },
  knobOn: { alignSelf: 'flex-end' },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#1F2937' },
  detail: { marginTop: 9, fontSize: 12, lineHeight: 19, color: '#4B5563' }
});
