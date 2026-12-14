import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    formatMoney,
    formatMoneyCompact,
    getRegion,
    regionForCurrency,
    resolveMobileMoneyCorrespondent,
    haversineDistance,
    isPointInPolygon,
    pointToPolygonDistance,
    isWorkerOnSite,
    calculateAreaHectares,
    validatePrice,
    detectDuplicatePurchase,
    validateQuantity,
    validateVoucherRedemption,
    getVoucherStatusAfterRedemption,
    calculateActiveVoucherValue,
    calculateTotalFeedRequired,
    calculatePoultryFCR,
    isMortalityAcceptable,
    assessWeightPerformance,
    validateMaterialChainOfCustody,
    summarizeProjectMaterials,
    generateBatchReport,
    getBatchWeek,
    isOverdue,
} from '../index';
import type { PriceBenchmark, Material, Voucher, User, PoultryBatch } from '../index';

describe('region & currency utilities', () => {
    it('maps regions to currencies and vice-versa', () => {
        assert.equal(getRegion('kinshasa').currency, 'CDF');
        assert.equal(getRegion('cotonou').currency, 'XOF');
        assert.equal(regionForCurrency('CDF').id, 'kinshasa');
        assert.equal(regionForCurrency('XOF').id, 'cotonou');
    });

    it('formats money in French locale with currency label', () => {
        const cdf = formatMoney(28000, 'CDF');
        assert.ok(cdf.includes('FC') || cdf.includes('CDF'), `Expected FC/CDF in "${cdf}"`);
        const xof = formatMoney(5000, 'XOF');
        assert.ok(xof.includes('CFA') || xof.includes('XOF'), `Expected CFA/XOF in "${xof}"`);
        const compact = formatMoneyCompact(1_500_000, 'CDF');
        assert.ok(compact.includes('M FC'), `Expected M FC in "${compact}"`);
    });

    it('resolves mobile money correspondent by phone prefix and currency', () => {
        assert.equal(resolveMobileMoneyCorrespondent('+243812345678', 'kinshasa', 'CDF').correspondent, 'VODACOM_MPESA_COD');
        assert.equal(resolveMobileMoneyCorrespondent('+243842345678', 'kinshasa', 'CDF').correspondent, 'ORANGE_COD');
        assert.equal(resolveMobileMoneyCorrespondent('+243992345678', 'kinshasa', 'CDF').correspondent, 'AIRTEL_COD');
        assert.equal(resolveMobileMoneyCorrespondent('+22997123456', 'cotonou', 'XOF').correspondent, 'MTN_MOMO_BEN');
        assert.equal(resolveMobileMoneyCorrespondent('+22995123456', 'cotonou', 'XOF').correspondent, 'MOOV_BEN');
    });
});

describe('geo-utils & geofencing', () => {
    const center = { latitude: -5.0386, longitude: 18.8166 };
    const d = 0.001; // ~111m half-side
    const square = [
        { latitude: center.latitude - d, longitude: center.longitude - d },
        { latitude: center.latitude - d, longitude: center.longitude + d },
        { latitude: center.latitude + d, longitude: center.longitude + d },
        { latitude: center.latitude + d, longitude: center.longitude - d },
    ];

    it('computes haversine distance accurately', () => {
        const dist = haversineDistance(center, { latitude: center.latitude + 0.001, longitude: center.longitude });
        assert.ok(dist > 110 && dist < 113, `Expected ~111.3m, got ${dist}`);
    });

    it('detects point inside polygon and edge distance', () => {
        assert.equal(isPointInPolygon(center, square), true);
        const outsideNearEdge = { latitude: center.latitude, longitude: center.longitude + d + 0.0002 };
        assert.equal(isPointInPolygon(outsideNearEdge, square), false);

        const edgeDist = pointToPolygonDistance(outsideNearEdge, square);
        assert.ok(edgeDist > 15 && edgeDist < 30, `Expected ~22m from edge, got ${edgeDist}`);

        // Within 50m buffer -> onSite should be true
        const check = isWorkerOnSite(outsideNearEdge, square, 50);
        assert.equal(check.onSite, true);

        // Far outside -> onSite should be false
        const farPoint = { latitude: center.latitude + 0.01, longitude: center.longitude + 0.01 };
        assert.equal(isWorkerOnSite(farPoint, square, 50).onSite, false);
    });

    it('calculates polygon area in hectares', () => {
        const areaHa = calculateAreaHectares(square);
        // 222m x 222m is ~4.9 hectares
        assert.ok(areaHa > 4.5 && areaHa < 5.2, `Expected ~4.9ha, got ${areaHa}`);
    });
});

describe('pricing-validator', () => {
    const benchmark: PriceBenchmark = {
        id: 'cement-kinshasa',
        category: 'cement',
        itemName: 'Ciment 50kg',
        region: 'kinshasa',
        currency: 'CDF',
        avgPrice: 26500,
        minPrice: 24000,
        maxPrice: 30000,
        unit: 'bag (50kg)',
        updatedAt: Date.now(),
    };

    it('approves valid price within variance threshold', () => {
        const res = validatePrice(28000, benchmark, { currency: 'CDF' });
        assert.equal(res.isValid, true);
        assert.equal(res.recommendation, 'approve');
    });

    it('flags price above threshold or currency mismatch', () => {
        const high = validatePrice(45000, benchmark, { currency: 'CDF' });
        assert.equal(high.isValid, false);
        assert.ok(high.flags.includes('price-above-threshold'));
        assert.equal(high.recommendation, 'reject');

        const mismatch = validatePrice(26500, benchmark, { currency: 'XOF' });
        assert.equal(mismatch.isValid, false);
        assert.ok(mismatch.flags.includes('currency-mismatch'));
        assert.equal(mismatch.recommendation, 'reject');
    });

    it('detects duplicate purchases and quantity anomalies', () => {
        const now = Date.now();
        const existing: Material[] = [{
            id: 'm1',
            projectId: 'p1',
            name: 'Ciment CILU',
            category: 'cement',
            quantity: 40,
            unit: 'sacs',
            unitPriceSubmitted: 28000,
            purchaseDate: now - 10000,
            status: 'purchased',
            trackingEvents: [],
        }];
        const dup = detectDuplicatePurchase(
            { name: 'Ciment CILU', category: 'cement', quantity: 40, unitPriceSubmitted: 28000 },
            existing,
        );
        assert.equal(dup.isDuplicate, true);

        const qtyRes = validateQuantity('cement', 1000, 1);
        assert.equal(qtyRes.valid, false);
        assert.equal(qtyRes.flag, 'quantity-anomaly');
    });
});

describe('voucher-logic', () => {
    const baseVoucher: Voucher = {
        id: 'v1',
        code: 'BON-TEST01',
        farmId: 'ferme-kikwit',
        createdBy: 'funder-1',
        amount: 500000,
        amountRedeemed: 100000,
        currency: 'CDF',
        restrictedTo: ['construction'],
        status: 'partially-redeemed',
        expiresAt: Date.now() + 86400000,
        createdAt: Date.now() - 86400000,
    };

    const approvedSupplier: User = {
        uid: 'sup-1',
        email: 'sup@ferme.local',
        displayName: 'Kin Matériaux',
        role: 'supplier',
        region: 'kinshasa',
        supplierCategory: 'construction',
        approvedByAdmin: true,
        createdAt: Date.now(),
    };

    it('validates redemption and enforces supplier category and balance', () => {
        const ok = validateVoucherRedemption(baseVoucher, approvedSupplier, 250000);
        assert.equal(ok.valid, true);
        assert.equal(ok.remainingAmount, 150000);

        const wrongCategorySupplier: User = { ...approvedSupplier, supplierCategory: 'feed' };
        const badCat = validateVoucherRedemption(baseVoucher, wrongCategorySupplier, 50000);
        assert.equal(badCat.valid, false);

        const missingCategorySupplier: User = { ...approvedSupplier, supplierCategory: undefined };
        const noCat = validateVoucherRedemption(baseVoucher, missingCategorySupplier, 50000);
        assert.equal(noCat.valid, false);

        const overBalance = validateVoucherRedemption(baseVoucher, approvedSupplier, 450000);
        assert.equal(overBalance.valid, false);
    });

    it('computes post-redemption status and active totals', () => {
        assert.equal(getVoucherStatusAfterRedemption(baseVoucher, 200000), 'partially-redeemed');
        assert.equal(getVoucherStatusAfterRedemption(baseVoucher, 400000), 'fully-redeemed');

        const summary = calculateActiveVoucherValue([baseVoucher]);
        assert.equal(summary.totalIssued, 500000);
        assert.equal(summary.totalRedeemed, 100000);
        assert.equal(summary.totalRemaining, 400000);
        assert.equal(summary.activeCount, 1);
    });
});

describe('farm-calculations, inventory-tracker & date-utils', () => {
    const batch: PoultryBatch = {
        id: 'b1',
        farmId: 'ferme-kikwit',
        batchNumber: 'LOT-2026-A',
        breed: 'Cobb 500',
        initialCount: 500,
        currentCount: 485,
        mortalityCount: 15,
        startDate: Date.now() - 20 * 86400000,
        expectedEndDate: Date.now() + 22 * 86400000,
        status: 'active',
        feedTotalKg: 650,
        region: 'kinshasa',
        currency: 'CDF',
        weeklyRecords: [
            { week: 1, avgWeightGrams: 185, mortalityThisWeek: 8, feedConsumedKg: 80, recordedAt: Date.now() - 14 * 86400000 },
            { week: 3, avgWeightGrams: 880, mortalityThisWeek: 7, feedConsumedKg: 570, recordedAt: Date.now() - 1 * 86400000 },
        ],
    };

    it('calculates poultry feed, FCR, mortality, and weight performance', () => {
        const totalFeed = calculateTotalFeedRequired(500, 6);
        assert.ok(totalFeed > 1400 && totalFeed < 1500);

        const fcr = calculatePoultryFCR(batch);
        assert.ok(fcr !== null && fcr > 1.4 && fcr < 1.8);

        const mort = isMortalityAcceptable(batch, 3);
        assert.equal(mort.acceptable, true);

        const perf = assessWeightPerformance(880, 3);
        assert.equal(perf.status, 'good');
    });

    it('validates chain of custody and generates multi-currency batch reports', () => {
        const mat: Material = {
            id: 'm1',
            projectId: 'p1',
            name: 'Ciment',
            category: 'cement',
            quantity: 20,
            unit: 'sacs',
            unitPriceSubmitted: 27000,
            purchaseDate: Date.now(),
            status: 'installed',
            trackingEvents: [
                { date: Date.now() - 3000, event: 'purchased', verifiedBy: 'Op' },
                { date: Date.now() - 1000, event: 'installed', verifiedBy: 'Op' },
            ],
        };
        const custody = validateMaterialChainOfCustody(mat);
        assert.equal(custody.complete, false);
        assert.deepEqual(custody.missingSteps, ['in-transit', 'delivered-site']);

        const summary = summarizeProjectMaterials([mat]);
        assert.equal(summary.installed, 1);
        assert.equal(summary.completionPercent, 100);

        const reportCDF = generateBatchReport(batch);
        assert.equal(reportCDF.currency, 'CDF');
        assert.ok(reportCDF.estimatedRevenue > 0);

        const reportXOF = generateBatchReport(batch, 'XOF');
        assert.equal(reportXOF.currency, 'XOF');
        assert.equal(reportXOF.estimatedRevenue, reportXOF.estimatedRevenueXOF);
    });

    it('clamps getBatchWeek between 1 and 6 including Day 0', () => {
        assert.equal(getBatchWeek(Date.now()), 1);
        assert.equal(getBatchWeek(Date.now() - 10 * 86400000), 2);
        assert.equal(getBatchWeek(Date.now() - 60 * 86400000), 6);
        assert.equal(isOverdue(Date.now() - 1000), true);
        assert.equal(isOverdue(Date.now() + 60000), false);
    });
});
