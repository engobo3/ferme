import type { CurrencyCode } from '../region';

export interface Material {
    id: string;
    projectId: string;
    name: string;
    category: MaterialCategory;
    quantity: number;
    unit: string;
    unitPriceSubmitted: number;
    unitPriceBenchmark?: number;
    priceVariancePercent?: number;
    currency?: CurrencyCode;
    region?: string;
    purchaseDate?: number;
    supplierId?: string;
    status: 'quoted' | 'approved' | 'purchased' | 'delivered' | 'installed' | 'damaged' | 'missing' | 'theft_risk';
    trackingEvents: MaterialTrackingEvent[];
}

export type MaterialCategory =
    | 'cement' | 'blocks' | 'sand' | 'gravel'
    | 'rebar' | 'roofing' | 'timber' | 'plumbing'
    | 'electrical' | 'paint' | 'other';

export interface MaterialTrackingEvent {
    date: number;
    event: 'purchased' | 'in-transit' | 'delivered-site' | 'installed' | 'damaged' | 'missing';
    verifiedBy: string;
    photoUrl?: string;
    gpsLocation?: { latitude: number; longitude: number };
    isOnSite?: boolean;
    distanceFromSite?: number;
    theftRisk?: boolean;
    notes?: string;
}

export interface PriceBenchmark {
    materialCategory: MaterialCategory;
    region: string;
    avgPrice: number;
    minPrice: number;
    maxPrice: number;
    currency: CurrencyCode;
    lastUpdated: number;
    sampleSize: number;
}

export interface SupplierPriceSubmission {
    id: string;
    supplierId: string;
    supplierName: string;
    category: MaterialCategory;
    name: string;
    unitPrice: number;
    unit: string;
    region: string;
    currency?: CurrencyCode;
    variancePercent?: number;
    status: 'recorded' | 'flagged' | 'flagged_low' | 'approved' | 'rejected';
    submittedAt: number;
    reviewedBy?: string;
    reviewedAt?: number;
}
