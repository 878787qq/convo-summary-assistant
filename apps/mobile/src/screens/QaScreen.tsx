import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { answerQuestion } from '@convo/agents';
import { mobileRecord, mobileSummary } from '../services/mockData';

interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
}

export default function QaScreen() {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Message[]>([
    { id: 1, role: 'assistant', text: '已连接到演示知识库。你可以问“金额是多少？”或“有哪些待办？”' }
  ]);

  const submit = () => {
    if (!question.trim()) return;
    const answer = answerQuestion(question, [mobileRecord], [mobileSummary]);
    setMessages((current) => [
      ...current,
      { id: Date.now(), role: 'user', text: question.trim() },
      { id: Date.now() + 1, role: 'assistant', text: answer.answer }
    ]);
    setQuestion('');
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.eyebrow}>KNOWLEDGE</Text>
        <Text style={styles.title}>知识库问答</Text>
        {messages.map((message) => (
          <View key={message.id} style={[styles.bubble, message.role === 'user' ? styles.user : styles.assistant]}>
            <Text style={[styles.bubbleText, message.role === 'user' && styles.userText]}>{message.text}</Text>
          </View>
        ))}
      </ScrollView>
      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={question}
          onChangeText={setQuestion}
          placeholder="问一个关于会话的问题"
          placeholderTextColor="#9CA3AF"
        />
        <Pressable style={styles.send} onPress={submit} accessibilityRole="button" accessibilityLabel="发送问题">
          <Text style={styles.sendText}>提问</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#F6F7FB' },
  content: { padding: 20, paddingBottom: 110 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 2, color: '#4F6BFF' },
  title: { marginTop: 8, marginBottom: 18, fontSize: 23, fontWeight: '600', color: '#1F2937' },
  bubble: { maxWidth: '86%', borderRadius: 18, padding: 13, marginBottom: 12 },
  assistant: { alignSelf: 'flex-start', backgroundColor: '#FFFFFF' },
  user: { alignSelf: 'flex-end', backgroundColor: '#4F6BFF' },
  bubbleText: { fontSize: 13, lineHeight: 20, color: '#4B5563' },
  userText: { color: '#FFFFFF' },
  composer: { position: 'absolute', left: 16, right: 16, bottom: 84, flexDirection: 'row', gap: 8 },
  input: { flex: 1, minHeight: 46, borderRadius: 14, paddingHorizontal: 14, backgroundColor: '#FFFFFF', fontSize: 13, color: '#1F2937' },
  send: { minWidth: 68, minHeight: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: '#7C5CFF' },
  sendText: { fontSize: 13, fontWeight: '600', color: '#FFFFFF' }
});
