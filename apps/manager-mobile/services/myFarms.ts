import firestore from '@react-native-firebase/firestore';
import auth from '@react-native-firebase/auth';

export interface MyFarms {
    role: string;
    /** Farm ids the user works with; null means "all farms" (admin). */
    farmIds: string[] | null;
}

/**
 * The farms the signed-in user is attached to: the ones on their profile and
 * the ones they manage (operator), the ones they own (investor), all (admin).
 */
export async function getMyFarms(): Promise<MyFarms> {
    const uid = auth().currentUser?.uid;
    if (!uid) return { role: 'operator', farmIds: [] };
    const db = firestore();
    const profile = (await db.collection('users').doc(uid).get()).data() ?? {};
    const role = typeof profile.role === 'string' ? profile.role : 'operator';
    if (role === 'admin') return { role, farmIds: null };

    const ids = new Set<string>(Array.isArray(profile.farmIds) ? profile.farmIds.filter((x: unknown) => typeof x === 'string') : []);
    const field = role === 'funder' ? 'ownerId' : 'managerId';
    const linked = await db.collection('farms').where(field, '==', uid).get();
    linked.docs.forEach((d) => ids.add(d.id));
    return { role, farmIds: [...ids] };
}
