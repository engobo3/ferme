import React from 'react';
import type { TaskStatus } from '@diaspora-trust/core-logic';
import { getTaskStatusDisplay } from '../hooks/useTaskStatus';
import { useI18n } from '../i18n/I18nProvider';
import type { Locale } from '../i18n/strings';

interface StatusBadgeProps {
    status: TaskStatus;
    size?: 'sm' | 'md' | 'lg';
    locale?: Locale;
}

export function StatusBadge({ status, size = 'md', locale }: StatusBadgeProps) {
    const { locale: contextLocale } = useI18n();
    const display = getTaskStatusDisplay(status, locale ?? contextLocale);
    const fontSize = size === 'sm' ? '0.7rem' : size === 'lg' ? '1rem' : '0.8rem';
    const padding = size === 'sm' ? '2px 8px' : size === 'lg' ? '6px 16px' : '4px 12px';

    return (
        <span
            style={{
                backgroundColor: display.bgColor,
                color: display.color,
                fontSize,
                padding,
                borderRadius: '12px',
                fontWeight: 600,
                display: 'inline-block',
            }}
        >
            {display.label}
        </span>
    );
}
