/**
 * Seed the local Firebase emulator suite with demo accounts and data
 * for testing the three apps together. Idempotent — safe to re-run.
 *
 * Usage: npm run seed:emulator   (emulators must be running)
 *
 * Accounts created (password for all: demo-ferme-2026):
 *   operateur@ferme.local     — operator "Michel Opérateur" (mobile app)
 *   investisseur@ferme.local  — funder "Aline Diaspora" (investor web)
 *   fournisseur@ferme.local   — supplier "Quincaillerie Kin-Matériaux" (supplier web)
 */
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || 'localhost:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || 'localhost:9099';
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'ferme-9b64f';

const admin = require('firebase-admin');
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });

const PASSWORD = 'demo-ferme-2026';
const FARM_ID = 'ferme-kikwit';
const PROJECT_ID = 'chantier-kikwit';
// Kikwit, RD Congo
const FARM_LOCATION = { latitude: -5.0386, longitude: 18.8166 };
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

async function ensureUser(email, displayName) {
    const auth = admin.auth();
    try {
        return await auth.getUserByEmail(email);
    } catch {
        return await auth.createUser({ email, password: PASSWORD, displayName });
    }
}

async function seed() {
    const db = admin.firestore();
    const now = Date.now();

    // --- Accounts ---
    const operator = await ensureUser('operateur@ferme.local', 'Michel Opérateur');
    const funder = await ensureUser('investisseur@ferme.local', 'Aline Diaspora');
    const supplier = await ensureUser('fournisseur@ferme.local', 'Quincaillerie Kin-Matériaux');

    await db.collection('users').doc(operator.uid).set({
        uid: operator.uid,
        email: 'operateur@ferme.local',
        displayName: 'Michel Opérateur',
        role: 'operator',
        region: 'kinshasa',
        farmIds: [FARM_ID],
        phoneNumber: '+243810000001',
        createdAt: now,
        updatedAt: now,
    }, { merge: true });

    await db.collection('users').doc(funder.uid).set({
        uid: funder.uid,
        email: 'investisseur@ferme.local',
        displayName: 'Aline Diaspora',
        role: 'funder',
        region: 'kinshasa',
        totalInvested: 12_000_000,
        availableBalance: 5_000_000,
        createdAt: now,
        updatedAt: now,
    }, { merge: true });

    await db.collection('users').doc(supplier.uid).set({
        uid: supplier.uid,
        email: 'fournisseur@ferme.local',
        displayName: 'Quincaillerie Kin-Matériaux',
        role: 'supplier',
        region: 'kinshasa',
        supplierCategory: 'construction',
        approvedByAdmin: true,
        phoneNumber: '+243820000002',
        createdAt: now,
        updatedAt: now,
    }, { merge: true });

    // --- Farm ---
    await db.collection('farms').doc(FARM_ID).set({
        id: FARM_ID,
        name: 'Ferme de Kikwit',
        location: { ...FARM_LOCATION, address: 'Route de Vanga, Kikwit' },
        region: 'kinshasa',
        sizeHectares: 2.5,
        cropType: 'Volaille (poulets de chair)',
        ownerId: funder.uid,
        managerId: operator.uid,
        status: 'active',
        createdAt: now,
    }, { merge: true });

    // Geofence around the farm (~100m square) for the clock-in demo.
    const d = 0.001;
    const boundary = [
        { latitude: FARM_LOCATION.latitude - d, longitude: FARM_LOCATION.longitude - d },
        { latitude: FARM_LOCATION.latitude - d, longitude: FARM_LOCATION.longitude + d },
        { latitude: FARM_LOCATION.latitude + d, longitude: FARM_LOCATION.longitude + d },
        { latitude: FARM_LOCATION.latitude + d, longitude: FARM_LOCATION.longitude - d },
    ];

    // --- Tasks (idempotent via fixed doc ids) ---
    const tasks = [
        {
            id: 'demo-pesee-lot-a',
            title: 'Pesée hebdomadaire — Lot A',
            description: 'Peser 30 poulets au hasard du lot A et enregistrer le poids moyen. Photo de la balance exigée.',
            status: 'pending',
            dueDate: now + 2 * DAY,
            payoutAmount: 75_000,
            targetBoundary: boundary,
            evidence: [],
        },
        {
            id: 'demo-cloture-poulailler',
            title: 'Réparer la clôture du poulailler',
            description: 'Remplacer le grillage endommagé côté est avant les pluies. Photo avant/après exigée.',
            status: 'pending',
            dueDate: now - 3 * DAY, // en retard
            payoutAmount: 120_000,
            evidence: [],
        },
        {
            id: 'demo-vaccination-lot-a',
            title: 'Vaccination des poussins — Lot A',
            description: 'Vaccination Newcastle des 480 poussins du lot A.',
            status: 'in_review',
            dueDate: now - 1 * DAY,
            payoutAmount: 150_000,
            evidence: [{
                photoUrl: 'https://images.unsplash.com/photo-1548550023-2bdb3c5beed7?w=600&auto=format&fit=crop&q=80',
                gpsLocation: FARM_LOCATION,
                timestamp: now - 1 * DAY,
                notes: 'Vaccination terminée, 480 poussins traités',
            }],
        },
        {
            id: 'demo-nettoyage-poulailler',
            title: 'Nettoyage complet du poulailler',
            description: 'Désinfection complète avant l’arrivée du nouveau lot.',
            status: 'completed',
            dueDate: now - 10 * DAY,
            payoutAmount: 60_000,
            isPaid: true,
            evidence: [{
                photoUrl: 'https://images.unsplash.com/photo-1516467508483-a7212febe31a?w=600&auto=format&fit=crop&q=80',
                gpsLocation: FARM_LOCATION,
                timestamp: now - 9 * DAY,
            }],
        },
    ];

    for (const task of tasks) {
        const { id, ...data } = task;
        await db.collection('tasks').doc(id).set({
            farmId: FARM_ID,
            assignedTo: operator.uid,
            payoutCurrency: 'CDF',
            isPaid: false,
            createdAt: now - 7 * DAY,
            updatedAt: now,
            ...data,
        }, { merge: true });
    }

    // --- Materials (chantier) ---
    const materials = [
        {
            id: 'demo-ciment-cilu',
            name: 'Ciment CILU 50 kg',
            category: 'cement',
            quantity: 40,
            unit: 'sacs',
            unitPriceSubmitted: 28_000,
            unitPriceBenchmark: 26_500,
            status: 'delivered',
            trackingEvents: [
                { date: now - 5 * DAY, event: 'purchased', verifiedBy: 'Michel Opérateur' },
                { date: now - 3 * DAY, event: 'in-transit', verifiedBy: 'Michel Opérateur' },
                { date: now - 1 * DAY, event: 'delivered-site', verifiedBy: 'Michel Opérateur', gpsLocation: FARM_LOCATION },
            ],
        },
        {
            id: 'demo-fer-beton',
            name: 'Fer à béton 12 mm',
            category: 'rebar',
            quantity: 60,
            unit: 'barres',
            unitPriceSubmitted: 22_000,
            unitPriceBenchmark: 21_500,
            status: 'purchased',
            trackingEvents: [
                { date: now - 1 * DAY, event: 'purchased', verifiedBy: 'Michel Opérateur' },
            ],
        },
        {
            id: 'demo-blocs-15',
            name: 'Blocs ciment 15',
            category: 'blocks',
            quantity: 500,
            unit: 'pièces',
            unitPriceSubmitted: 1_800,
            unitPriceBenchmark: 1_750,
            status: 'installed',
            trackingEvents: [
                { date: now - 12 * DAY, event: 'purchased', verifiedBy: 'Michel Opérateur' },
                { date: now - 10 * DAY, event: 'in-transit', verifiedBy: 'Michel Opérateur' },
                { date: now - 8 * DAY, event: 'delivered-site', verifiedBy: 'Michel Opérateur', gpsLocation: FARM_LOCATION },
                { date: now - 2 * DAY, event: 'installed', verifiedBy: 'Michel Opérateur', gpsLocation: FARM_LOCATION },
            ],
        },
    ];

    for (const material of materials) {
        const { id, ...data } = material;
        await db.collection('materials').doc(id).set({
            projectId: PROJECT_ID,
            purchaseDate: data.trackingEvents[0].date,
            updatedAt: now,
            ...data,
        }, { merge: true });
    }

    // --- Price Benchmarks (Kinshasa CDF & Cotonou XOF) ---
    const benchmarks = [
        {
            id: 'cement-kinshasa',
            category: 'cement',
            region: 'kinshasa',
            currency: 'CDF',
            unit: 'bag (50kg)',
            averagePrice: 26_500,
            minPrice: 24_000,
            maxPrice: 30_000,
            sampleCount: 12,
            lastUpdated: now - 2 * DAY,
        },
        {
            id: 'rebar-kinshasa',
            category: 'rebar',
            region: 'kinshasa',
            currency: 'CDF',
            unit: 'bar (12m)',
            averagePrice: 21_500,
            minPrice: 19_500,
            maxPrice: 24_000,
            sampleCount: 8,
            lastUpdated: now - 3 * DAY,
        },
        {
            id: 'blocks-kinshasa',
            category: 'blocks',
            region: 'kinshasa',
            currency: 'CDF',
            unit: 'piece',
            averagePrice: 1_750,
            minPrice: 1_500,
            maxPrice: 2_000,
            sampleCount: 15,
            lastUpdated: now - 1 * DAY,
        },
        {
            id: 'cement-cotonou',
            category: 'cement',
            region: 'cotonou',
            currency: 'XOF',
            unit: 'bag (50kg)',
            averagePrice: 4_800,
            minPrice: 4_500,
            maxPrice: 5_200,
            sampleCount: 10,
            lastUpdated: now - 2 * DAY,
        },
    ];

    for (const bm of benchmarks) {
        const { id, ...data } = bm;
        await db.collection('price_benchmarks').doc(id).set(data, { merge: true });
    }

    // --- Supplier Prices ---
    const supplierPrices = [
        {
            id: 'demo-price-ciment-approved',
            supplierId: supplier.uid,
            supplierName: 'Quincaillerie Kin-Matériaux',
            category: 'cement',
            itemName: 'Ciment CILU 50 kg (42.5R)',
            unitPrice: 27_000,
            currency: 'CDF',
            unit: 'bag (50kg)',
            region: 'kinshasa',
            effectiveDate: now - 4 * DAY,
            approvedByAdmin: true,
        },
        {
            id: 'demo-price-fer-pending',
            supplierId: supplier.uid,
            supplierName: 'Quincaillerie Kin-Matériaux',
            category: 'rebar',
            itemName: 'Fer à béton haute adhérence 12mm',
            unitPrice: 22_500,
            currency: 'CDF',
            unit: 'bar (12m)',
            region: 'kinshasa',
            effectiveDate: now - 1 * DAY,
            approvedByAdmin: false,
        },
        {
            id: 'demo-price-toiture-pending',
            supplierId: supplier.uid,
            supplierName: 'Quincaillerie Kin-Matériaux',
            category: 'roofing',
            itemName: 'Tôle galvanisée BG28 (3m)',
            unitPrice: 34_000,
            currency: 'CDF',
            unit: 'sheet',
            region: 'kinshasa',
            effectiveDate: now - 6 * HOUR,
            approvedByAdmin: false,
        },
    ];

    for (const sp of supplierPrices) {
        const { id, ...data } = sp;
        await db.collection('supplier_prices').doc(id).set(data, { merge: true });
    }

    // --- Vouchers & Voucher Requests ---
    await db.collection('vouchers').doc('demo-voucher-active').set({
        id: 'demo-voucher-active',
        code: 'BON-DEMO01',
        projectId: PROJECT_ID,
        issuedBy: funder.uid,
        supplierId: supplier.uid,
        supplierName: 'Quincaillerie Kin-Matériaux',
        category: 'construction',
        amount: 450_000,
        currency: 'CDF',
        status: 'active',
        description: '40 sacs de ciment CILU + transport chantier Kikwit',
        createdAt: now - 2 * DAY,
        expiresAt: now + 5 * DAY,
    }, { merge: true });

    await db.collection('voucher_requests').doc('demo-voucher-req-1').set({
        id: 'demo-voucher-req-1',
        requestedBy: operator.uid,
        requesterName: 'Michel Opérateur',
        farmId: FARM_ID,
        projectId: PROJECT_ID,
        category: 'feed',
        amount: 320_000,
        currency: 'CDF',
        supplierName: 'Provenderie du Kwango',
        description: '10 sacs aliment croissance poulet de chair (50kg)',
        status: 'pending_approval',
        createdAt: now - 5 * HOUR,
    }, { merge: true });

    // --- Poultry Batch ---
    await db.collection('poultry_batches').doc('batch-kikwit-lot-a').set({
        id: 'batch-kikwit-lot-a',
        farmId: FARM_ID,
        breed: 'Cobb 500 (Chair)',
        initialCount: 500,
        currentCount: 482,
        hatchDate: now - 21 * DAY,
        status: 'active',
        mortalityLogs: [
            { date: now - 18 * DAY, count: 10, cause: 'Stress transport initial', loggedBy: operator.uid },
            { date: now - 10 * DAY, count: 8, cause: 'Chaleur nocturne', loggedBy: operator.uid },
        ],
        feedLogs: [
            { date: now - 14 * DAY, bagsConsumed: 6, feedType: 'starter', costPerBag: 85_000, currency: 'CDF' },
            { date: now - 7 * DAY, bagsConsumed: 9, feedType: 'grower', costPerBag: 82_000, currency: 'CDF' },
        ],
    }, { merge: true });

    // --- IoT Sensor Readings & Alerts (Watchtower) ---
    await db.collection('sensor_readings').doc('sensor-temp-poulailler-1').set({
        deviceId: 'probe-kikwit-01',
        farmId: FARM_ID,
        zone: 'Poulailler Principal — Lot A',
        type: 'temperature',
        value: 28.4,
        unit: '°C',
        timestamp: now - 10 * 60 * 1000,
    }, { merge: true });

    await db.collection('sensor_readings').doc('sensor-hum-poulailler-1').set({
        deviceId: 'probe-kikwit-02',
        farmId: FARM_ID,
        zone: 'Poulailler Principal — Lot A',
        type: 'humidity',
        value: 64,
        unit: '%',
        timestamp: now - 10 * 60 * 1000,
    }, { merge: true });

    await db.collection('sensor_readings').doc('sensor-water-tank-1').set({
        deviceId: 'probe-kikwit-03',
        farmId: FARM_ID,
        zone: 'Château d’eau 2000L',
        type: 'water_level',
        value: 78,
        unit: '%',
        timestamp: now - 15 * 60 * 1000,
    }, { merge: true });

    await db.collection('sensor_alerts').doc('alert-temp-spike-1').set({
        deviceId: 'probe-kikwit-01',
        farmId: FARM_ID,
        type: 'temperature',
        severity: 'warning',
        message: 'Pic thermique à 32.5°C détecté dans le Poulailler Principal (seuil: 31°C). Ventilation activée.',
        value: 32.5,
        threshold: 31.0,
        timestamp: now - 2 * HOUR,
        acknowledged: false,
    }, { merge: true });

    console.log('--- Émulateur alimenté avec succès ---');
    console.log(`Opérateur    : operateur@ferme.local / ${PASSWORD} (uid ${operator.uid})`);
    console.log(`Investisseur : investisseur@ferme.local / ${PASSWORD} (uid ${funder.uid})`);
    console.log(`Fournisseur  : fournisseur@ferme.local / ${PASSWORD} (uid ${supplier.uid})`);
    console.log(`Ferme        : ${FARM_ID} · ${tasks.length} tâches · ${materials.length} matériaux · Bon actif: BON-DEMO01`);
}

seed()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('Échec du seed :', err);
        process.exit(1);
    });
