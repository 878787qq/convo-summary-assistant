import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { mobileRecord, mobileSummary } from '../services/mockData';

export default function SummaryScreen() {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.eyebrow}>SUMMARY</Text>
      <Text style={styles.title}>{mobileRecord.title}</Text>
      <Text style={styles.meta}>来源：手机主动录音 · 摘要在桌面枢纽生成</Text>

      <View style={styles.hero}>
        <Text style={styles.heroText}>{mobileSummary.brief}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>关键要点</Text>
        {mobileSummary.keyPoints.map((point, index) => (
          <Text key={`${point}-${index}`} style={styles.bullet}>· {point}</Text>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>待办与金额</Text>
        {mobileSummary.todos.map((todo, index) => (
          <Text key={`${todo.text}-${index}`} style={styles.bullet}>· {todo.dueAt || '待定'}：{todo.text}</Text>
        ))}
        {mobileSummary.amounts.map((amount, index) => (
          <Text key={`${amount.value}-${index}`} style={styles.amount}>¥{amount.value.toLocaleString('zh-CN')}</Text>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>原文引用</Text>
        {mobileSummary.citations.map((citation) => (
          <Text key={citation.segmentId} style={styles.quote}>“{citation.quote}”</Text>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F7FB' },
  content: { padding: 20, paddingBottom: 120 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 2, color: '#4F6BFF' },
  title: { marginTop: 8, fontSize: 23, fontWeight: '600', color: '#1F2937' },
  meta: { marginTop: 6, fontSize: 12, color: '#9CA3AF' },
  hero: { marginTop: 18, borderRadius: 20, padding: 16, backgroundColor: '#E9EDFF' },
  heroText: { fontSize: 14, lineHeight: 22, color: '#1F2937' },
  card: { marginTop: 16, borderRadius: 20, padding: 16, backgroundColor: '#FFFFFF', shadowColor: '#4F6BFF', shadowOpacity: 0.06, shadowRadius: 16, elevation: 3 },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#1F2937' },
  bullet: { marginTop: 9, fontSize: 13, lineHeight: 20, color: '#4B5563' },
  amount: { marginTop: 10, fontSize: 17, fontWeight: '600', color: '#7C5CFF' },
  quote: { marginTop: 9, fontSize: 12, lineHeight: 19, color: '#6B7280' }
});
