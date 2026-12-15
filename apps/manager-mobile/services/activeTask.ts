import firestore from '@react-native-firebase/firestore';
import auth from '@react-native-firebase/auth';

export type ActiveTask =
    | { taskId: string; problem: null }
    | { taskId: null; problem: 'none' | 'several' | 'error' };

/**
 * Which task a piece of evidence captured from the Tools tab belongs to.
 * Only the operator's own open tasks qualify, and only when there is exactly
 * one: attaching a photo to "whichever task comes first" would file proof
 * under the wrong work (and the wrong payment).
 */
export async function resolveActiveTask(): Promise<ActiveTask> {
    const uid = auth().currentUser?.uid;
    if (!uid) return { taskId: null, problem: 'none' };
    try {
        const snap = await firestore()
            .collection('tasks')
            .where('assignedTo', '==', uid)
            .where('status', 'in', ['pending', 'rejected'])
            .limit(2)
            .get();
        if (snap.empty) return { taskId: null, problem: 'none' };
        if (snap.size > 1) return { taskId: null, problem: 'several' };
        return { taskId: snap.docs[0].id, problem: null };
    } catch {
        return { taskId: null, problem: 'error' };
    }
}

export function activeTaskMessage(problem: 'none' | 'several' | 'error'): [string, string] {
    if (problem === 'several') {
        return ['Plusieurs tâches en cours', 'Ouvrez la tâche concernée depuis l’accueil, puis ajoutez la preuve depuis cette tâche.'];
    }
    if (problem === 'error') {
        return ['Tâche introuvable', 'Impossible de vérifier vos tâches. Ouvrez la tâche depuis l’accueil et réessayez.'];
    }
    return ['Aucune tâche en cours', 'Vous n’avez pas de tâche ouverte à laquelle rattacher cette preuve.'];
}
