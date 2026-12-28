export type CourierPartnerCode =
  'PATHAO' | 'STEADFAST' | 'REDX' | 'SELF_PICKUP';

export interface CourierBookingRequest {
  orderNumber: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  amountToCollectPoisha: number;
  weightGrams?: number;
}

export interface CourierBookingResult {
  partner: CourierPartnerCode;
  trackingId: string;
  status: string;
}

export interface CourierProvider {
  readonly partner: CourierPartnerCode;
  bookParcel(req: CourierBookingRequest): Promise<CourierBookingResult>;
  getTrackingStatus(trackingId: string): Promise<string>;
}
