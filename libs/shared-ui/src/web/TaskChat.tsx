import React, { useMemo, useState } from 'react';
import { colors, spacing, radius, typeScale } from '../theme/tokens';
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

    // Top-to-bottom list: sort oldest-first regardless of caller ordering
    const sortedMessages = useMemo(
        () => [...messages].sort((a, b) => a.timestamp - b.timestamp),
        [messages]
    );

    const handleSend = () => {
        const trimmed = input.trim();
        if (!trimmed) return;
        onSend(trimmed);
        setInput('');
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div style={{ flex: 1, overflowY: 'auto', padding: `${spacing.md}px` }}>
                {sortedMessages.map(msg => {
                    const isMe = msg.senderId === currentUserId;
                    return (
                        <div
                            key={msg.id}
                            style={{
                                display: 'flex',
                                justifyContent: isMe ? 'flex-end' : 'flex-start',
                                marginBottom: `${spacing.sm}px`,
                            }}
                        >
                            <div
                                style={{
                                    maxWidth: '70%',
                                    padding: '10px 14px',
                                    borderRadius: `${radius.md}px`,
                                    backgroundColor: isMe ? colors.primary : colors.surfaceMuted,
                                    color: isMe ? colors.onPrimary : colors.text,
                                }}
                            >
                                {!isMe && (
                                    <div style={{ fontSize: '11px', color: colors.textMuted, fontWeight: 600, marginBottom: '2px' }}>
                                        {msg.senderName}
                                    </div>
                                )}
                                <div style={{ fontSize: `${typeScale.label}px` }}>{msg.text}</div>
                                <div style={{ fontSize: '10px', color: isMe ? colors.primarySoft : colors.textFaint, marginTop: '4px', textAlign: 'right' }}>
                                    {new Date(msg.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>
            <div style={{ display: 'flex', padding: `${spacing.sm}px`, borderTop: `1px solid ${colors.border}`, gap: `${spacing.sm}px` }}>
                <input
                    value={input}
                    onChange={e => setInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={t('chat.placeholder')}
                    style={{
                        flex: 1, border: `1px solid ${colors.borderStrong}`, borderRadius: `${radius.full}px`,
                        padding: '8px 16px', fontSize: `${typeScale.label}px`, outline: 'none', color: colors.text,
                    }}
                />
                <button
                    onClick={handleSend}
                    style={{
                        backgroundColor: colors.primary, color: colors.onPrimary, border: 'none',
                        borderRadius: `${radius.full}px`, padding: '8px 16px', fontWeight: 600,
                        fontSize: `${typeScale.label}px`, cursor: 'pointer',
                    }}
                >
                    {t('common.send')}
                </button>
            </div>
        </div>
    );
}
