import React from 'react';
import { View, Text, TouchableOpacity, Image, StyleSheet } from 'react-native';
import { colors, spacing, radius, typeScale, MIN_TOUCH_TARGET } from '../theme/tokens';
import { useI18n } from '../i18n/I18nProvider';

interface PhotoUploadProps {
    photoUri?: string;
    onCapture: () => void;
    onRemove?: () => void;
    label?: string;
    required?: boolean;
}

export function PhotoUpload({ photoUri, onCapture, onRemove, label, required = false }: PhotoUploadProps) {
    const { t } = useI18n();
    const resolvedLabel = label ?? t('task.evidence');
    return (
        <View style={styles.container}>
            <Text style={styles.label}>
                {resolvedLabel}{required && <Text style={styles.required}> *</Text>}
            </Text>
            {photoUri ? (
                <View style={styles.previewContainer}>
                    <Image source={{ uri: photoUri }} style={styles.preview} />
                    <View style={styles.actions}>
                        <TouchableOpacity style={styles.retakeButton} onPress={onCapture}>
                            <Text style={styles.retakeText}>{t('task.retakePhoto')}</Text>
                        </TouchableOpacity>
                        {onRemove && (
                            <TouchableOpacity style={styles.removeButton} onPress={onRemove}>
                                <Text style={styles.removeText}>{t('common.delete')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                </View>
            ) : (
                <TouchableOpacity style={styles.captureButton} onPress={onCapture}>
                    <Text style={styles.captureIcon}>+</Text>
                    <Text style={styles.captureText}>{t('task.addPhoto')}</Text>
                </TouchableOpacity>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: { marginVertical: spacing.sm },
    label: { fontSize: typeScale.label, fontWeight: '600', color: colors.text, marginBottom: spacing.xs },
    required: { color: colors.danger },
    captureButton: {
        borderWidth: 2, borderColor: colors.borderStrong, borderStyle: 'dashed', borderRadius: radius.md,
        padding: spacing.xxl, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceMuted,
        minHeight: MIN_TOUCH_TARGET * 2,
    },
    captureIcon: { fontSize: typeScale.display, color: colors.textFaint },
    captureText: { fontSize: typeScale.label, color: colors.textMuted, marginTop: spacing.xs },
    previewContainer: { borderRadius: radius.md, overflow: 'hidden' },
    preview: { width: '100%', height: 200, borderRadius: radius.md },
    actions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.sm },
    retakeButton: { padding: spacing.sm, minHeight: MIN_TOUCH_TARGET, justifyContent: 'center' },
    retakeText: { color: colors.primary, fontWeight: '600', fontSize: typeScale.label },
    removeButton: { padding: spacing.sm, minHeight: MIN_TOUCH_TARGET, justifyContent: 'center' },
    removeText: { color: colors.danger, fontWeight: '600', fontSize: typeScale.label },
});
