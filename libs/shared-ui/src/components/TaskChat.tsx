import React, { useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, FlatList, StyleSheet } from 'react-native';
import { colors, spacing, radius, typeScale, MIN_TOUCH_TARGET } from '../theme/tokens';
import { useI18n } from '../i18n/I18nProvider';

export interface ChatMessage {
    id: string;
    senderId: string;
    senderName: string;
    text: string;
    timestamp: number;
    taskId: string;
}

interface TaskChatProps {
    messages: ChatMessage[];
    currentUserId: string;
    onSend: (text: string) => void;
}

export function TaskChat({ messages, currentUserId, onSend }: TaskChatProps) {
    const { t } = useI18n();
    const [input, setInput] = useState('');

    // FlatList is inverted, so sort newest-first regardless of caller ordering
    const sortedMessages = useMemo(
        () => [...messages].sort((a, b) => b.timestamp - a.timestamp),
        [messages]
    );

    const handleSend = () => {
        const trimmed = input.trim();
        if (!trimmed) return;
        onSend(trimmed);
        setInput('');
    };

    return (
        <View style={styles.container}>
            <FlatList
                data={sortedMessages}
                keyExtractor={m => m.id}
                inverted
                renderItem={({ item }) => {
                    const isMe = item.senderId === currentUserId;
                    return (
                        <View style={[styles.bubble, isMe ? styles.myBubble : styles.theirBubble]}>
                            {!isMe && <Text style={styles.senderName}>{item.senderName}</Text>}
                            <Text style={[styles.messageText, isMe && styles.myText]}>{item.text}</Text>
                            <Text style={styles.timestamp}>
                                {new Date(item.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                            </Text>
                        </View>
                    );
                }}
            />
            <View style={styles.inputRow}>
                <TextInput
                    style={styles.input}
                    value={input}
                    onChangeText={setInput}
                    placeholder={t('chat.placeholder')}
                    placeholderTextColor={colors.textFaint}
                    onSubmitEditing={handleSend}
                />
                <TouchableOpacity style={styles.sendButton} onPress={handleSend}>
                    <Text style={styles.sendText}>{t('common.send')}</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    bubble: { padding: spacing.md, borderRadius: radius.md, marginVertical: spacing.xs, marginHorizontal: spacing.md, maxWidth: '80%' },
    myBubble: { backgroundColor: colors.primary, alignSelf: 'flex-end' },
    theirBubble: { backgroundColor: colors.surfaceMuted, alignSelf: 'flex-start' },
    senderName: { fontSize: typeScale.caption, color: colors.textMuted, marginBottom: 2, fontWeight: '600' },
    messageText: { fontSize: typeScale.label, color: colors.text },
    myText: { color: colors.onPrimary },
    timestamp: { fontSize: 10, color: colors.textFaint, marginTop: spacing.xs, alignSelf: 'flex-end' },
    inputRow: { flexDirection: 'row', padding: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
    input: { flex: 1, borderWidth: 1, borderColor: colors.borderStrong, borderRadius: radius.full, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, fontSize: typeScale.label, color: colors.text, minHeight: MIN_TOUCH_TARGET },
    sendButton: { marginLeft: spacing.sm, backgroundColor: colors.primary, borderRadius: radius.full, paddingHorizontal: spacing.lg, justifyContent: 'center', minHeight: MIN_TOUCH_TARGET },
    sendText: { color: colors.onPrimary, fontWeight: '600', fontSize: typeScale.label },
});
