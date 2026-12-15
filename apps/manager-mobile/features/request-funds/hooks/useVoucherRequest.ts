import { useState } from 'react';
import firestore from '@react-native-firebase/firestore';
import type { SupplierCategory } from '@diaspora-trust/core-logic';
import { settleWrite } from '../../../services/firestoreWrite';

interface VoucherRequestState {
    isSubmitting: boolean;
    error: string | null;
    success: boolean;
    /** True when the request is saved on the phone and will be sent later. */
    queued?: boolean;
}

/**
 * Hook for operators to request fund vouchers from investors.
 */
export function useVoucherRequest(farmId: string, operatorId: string) {
    const [state, setState] = useState<VoucherRequestState>({
        isSubmitting: false,
        error: null,
        success: false,
    });

    const requestVoucher = async (params: {
        amount: number;
        currency: string;
        purpose: string;
        restrictedTo: SupplierCategory[];
    }) => {
        if (!farmId) {
            // A request with no farm cannot be routed to the investor who owns it.
            setState({
                isSubmitting: false,
                error: 'Aucune ferme n’est associée à votre profil. Contactez l’administrateur.',
                success: false,
            });
            return;
        }
        setState({ isSubmitting: true, error: null, success: false });

        try {
            const outcome = await settleWrite(firestore().collection('voucher_requests').add({
                farmId,
                requestedBy: operatorId,
                amount: params.amount,
                currency: params.currency,
                purpose: params.purpose,
                restrictedTo: params.restrictedTo,
                status: 'pending_approval',
                createdAt: firestore.FieldValue.serverTimestamp(),
                requestedAtDevice: Date.now(),
            }));

            setState({ isSubmitting: false, error: null, success: true, queued: outcome === 'queued' });
        } catch (err) {
            setState({
                isSubmitting: false,
                error: err instanceof Error ? err.message : 'Échec de l’envoi de la demande',
                success: false,
            });
        }
    };

    return { ...state, requestVoucher };
}
