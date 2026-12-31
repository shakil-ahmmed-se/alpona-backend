import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../../db/database.service';
import type { AuthContext } from '../auth/auth.types';

export interface CmsSectionInput {
  sectionType: string;
  titleEn?: string;
  titleBn?: string;
  subtitleEn?: string;
  subtitleBn?: string;
  settingsJson?: Record<string, unknown>;
  displayOrder?: number;
  status?: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED';
  startsAt?: string | null;
  endsAt?: string | null;
}

const CAMPAIGN_STATUSES = [
  'DRAFT',
  'SCHEDULED',
  'ACTIVE',
  'EXPIRED',
  'ARCHIVED',
] as const;

function assertValidCampaignStatus(status: unknown): void {
  if (
    status !== undefined &&
    status !== null &&
    !CAMPAIGN_STATUSES.includes(status as (typeof CAMPAIGN_STATUSES)[number])
  ) {
    throw new BadRequestException(
      `status must be one of: ${CAMPAIGN_STATUSES.join(', ')}`,
    );
  }
}

@Injectable()
export class CmsService {
  constructor(private readonly db: DatabaseService) {}

  async getPublicHomepage() {
    return this.db.rows(
      `SELECT id, section_type, title_en, title_bn, subtitle_en, subtitle_bn,
              settings_json, display_order, status, starts_at, ends_at
       FROM cms_sections
       WHERE (status = 'PUBLISHED' OR (status = 'SCHEDULED' AND (starts_at IS NULL OR starts_at <= NOW())))
         AND (ends_at IS NULL OR ends_at >= NOW())
       ORDER BY display_order ASC, created_at ASC`,
    );
  }

  async listAdminSections() {
    return this.db.rows(
      `SELECT * FROM cms_sections ORDER BY display_order ASC, created_at DESC`,
    );
  }

  async createSection(auth: AuthContext, input: CmsSectionInput) {
    const id = `cms-${randomUUID()}`;
    const row = await this.db.one(
      `INSERT INTO cms_sections
         (id, section_type, title_en, title_bn, subtitle_en, subtitle_bn, settings_json, display_order, status, starts_at, ends_at, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $12)
       RETURNING *`,
      [
        id,
        input.sectionType,
        input.titleEn ?? '',
        input.titleBn ?? '',
        input.subtitleEn ?? '',
        input.subtitleBn ?? '',
        JSON.stringify(input.settingsJson ?? {}),
        input.displayOrder ?? 0,
        input.status ?? 'DRAFT',
        input.startsAt ?? null,
        input.endsAt ?? null,
        auth.userId,
      ],
    );
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'CMS_SECTION_CREATE', 'cms_section', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        auth.userId,
        auth.role,
        id,
        JSON.stringify({ sectionType: input.sectionType }),
      ],
    );
    return row;
  }

  async updateSection(
    auth: AuthContext,
    id: string,
    input: Partial<CmsSectionInput>,
  ) {
    const existing = await this.db.one(
      'SELECT * FROM cms_sections WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('CMS section not found');

    const row = await this.db.one(
      `UPDATE cms_sections
       SET section_type = COALESCE($2, section_type),
           title_en = COALESCE($3, title_en),
           title_bn = COALESCE($4, title_bn),
           subtitle_en = COALESCE($5, subtitle_en),
           subtitle_bn = COALESCE($6, subtitle_bn),
           settings_json = COALESCE($7::jsonb, settings_json),
           display_order = COALESCE($8, display_order),
           status = COALESCE($9, status),
           starts_at = COALESCE($10, starts_at),
           ends_at = COALESCE($11, ends_at),
           updated_by = $12,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        input.sectionType ?? null,
        input.titleEn ?? null,
        input.titleBn ?? null,
        input.subtitleEn ?? null,
        input.subtitleBn ?? null,
        input.settingsJson ? JSON.stringify(input.settingsJson) : null,
        input.displayOrder ?? null,
        input.status ?? null,
        input.startsAt ?? null,
        input.endsAt ?? null,
        auth.userId,
      ],
    );
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'CMS_SECTION_UPDATE', 'cms_section', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        auth.userId,
        auth.role,
        id,
        JSON.stringify(input),
      ],
    );
    return row;
  }

  async deleteSection(auth: AuthContext, id: string) {
    const row = await this.db.one(
      'DELETE FROM cms_sections WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('CMS section not found');
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'CMS_SECTION_DELETE', 'cms_section', $4, '{}'::jsonb)`,
      [`aud-${randomUUID()}`, auth.userId, auth.role, id],
    );
    return { deleted: true };
  }

  async listPublicBanners() {
    return this.db.rows(
      `SELECT * FROM banners
       WHERE is_active = TRUE
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (ends_at IS NULL OR ends_at >= NOW())
       ORDER BY display_order ASC, created_at DESC`,
    );
  }

  async listAdminBanners() {
    return this.db.rows(
      'SELECT * FROM banners ORDER BY display_order ASC, created_at DESC',
    );
  }

  async createBanner(auth: AuthContext, input: Record<string, any>) {
    const id = `ban-${randomUUID()}`;
    const row = await this.db.one(
      `INSERT INTO banners
         (id, title_en, title_bn, description_en, description_bn, desktop_image_url, mobile_image_url, cta_label_en, cta_label_bn, cta_url, campaign_slug, display_order, starts_at, ends_at, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        id,
        input.titleEn ?? '',
        input.titleBn ?? '',
        input.descriptionEn ?? '',
        input.descriptionBn ?? '',
        input.desktopImageUrl,
        input.mobileImageUrl ?? null,
        input.ctaLabelEn ?? '',
        input.ctaLabelBn ?? '',
        input.ctaUrl ?? '/',
        input.campaignSlug ?? null,
        input.displayOrder ?? 0,
        input.startsAt ?? null,
        input.endsAt ?? null,
        input.isActive ?? true,
      ],
    );
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'BANNER_CREATE', 'banner', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        auth.userId,
        auth.role,
        id,
        JSON.stringify({ titleEn: input.titleEn }),
      ],
    );
    return row;
  }

  async updateBanner(
    auth: AuthContext,
    id: string,
    input: Record<string, any>,
  ) {
    const existing = await this.db.one('SELECT id FROM banners WHERE id = $1', [
      id,
    ]);
    if (!existing) throw new NotFoundException('Banner not found');
    const row = await this.db.one(
      `UPDATE banners
       SET title_en = COALESCE($2, title_en),
           title_bn = COALESCE($3, title_bn),
           description_en = COALESCE($4, description_en),
           description_bn = COALESCE($5, description_bn),
           desktop_image_url = COALESCE($6, desktop_image_url),
           mobile_image_url = COALESCE($7, mobile_image_url),
           cta_label_en = COALESCE($8, cta_label_en),
           cta_label_bn = COALESCE($9, cta_label_bn),
           cta_url = COALESCE($10, cta_url),
           campaign_slug = COALESCE($11, campaign_slug),
           display_order = COALESCE($12, display_order),
           starts_at = COALESCE($13, starts_at),
           ends_at = COALESCE($14, ends_at),
           is_active = COALESCE($15, is_active),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        input.titleEn ?? null,
        input.titleBn ?? null,
        input.descriptionEn ?? null,
        input.descriptionBn ?? null,
        input.desktopImageUrl ?? null,
        input.mobileImageUrl ?? null,
        input.ctaLabelEn ?? null,
        input.ctaLabelBn ?? null,
        input.ctaUrl ?? null,
        input.campaignSlug ?? null,
        input.displayOrder ?? null,
        input.startsAt ?? null,
        input.endsAt ?? null,
        input.isActive ?? null,
      ],
    );
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'BANNER_UPDATE', 'banner', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        auth.userId,
        auth.role,
        id,
        JSON.stringify(input),
      ],
    );
    return row;
  }

  async deleteBanner(auth: AuthContext, id: string) {
    const row = await this.db.one(
      'DELETE FROM banners WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Banner not found');
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'BANNER_DELETE', 'banner', $4, '{}'::jsonb)`,
      [`aud-${randomUUID()}`, auth.userId, auth.role, id],
    );
    return { deleted: true };
  }

  async listActiveCampaigns() {
    return this.db.rows(
      `SELECT * FROM campaigns
       WHERE (status = 'ACTIVE' OR (status = 'SCHEDULED' AND (starts_at IS NULL OR starts_at <= NOW())))
         AND (ends_at IS NULL OR ends_at >= NOW())
       ORDER BY starts_at ASC NULLS LAST, created_at DESC`,
    );
  }

  async listAdminCampaigns() {
    return this.db.rows('SELECT * FROM campaigns ORDER BY created_at DESC');
  }

  async createCampaign(auth: AuthContext, input: Record<string, any>) {
    assertValidCampaignStatus(input?.status);
    const id = `cmp-${randomUUID()}`;
    const row = await this.db.one(
      `INSERT INTO campaigns
         (id, name, slug, description_en, description_bn, image_url, starts_at, ends_at, discount_type, discount_value, coupon_code, included_ids, excluded_ids, outlet_scope, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15)
       RETURNING *`,
      [
        id,
        input.name,
        input.slug,
        input.descriptionEn ?? '',
        input.descriptionBn ?? '',
        input.imageUrl ?? null,
        input.startsAt ?? null,
        input.endsAt ?? null,
        input.discountType ?? null,
        input.discountValue ?? 0,
        input.couponCode ?? null,
        JSON.stringify(input.includedIds ?? []),
        JSON.stringify(input.excludedIds ?? []),
        JSON.stringify(input.outletScope ?? []),
        input.status ?? 'DRAFT',
      ],
    );
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'CAMPAIGN_CREATE', 'campaign', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        auth.userId,
        auth.role,
        id,
        JSON.stringify({ name: input.name, slug: input.slug }),
      ],
    );
    return row;
  }

  async updateCampaign(
    auth: AuthContext,
    id: string,
    input: Record<string, any>,
  ) {
    assertValidCampaignStatus(input?.status);
    const existing = await this.db.one(
      'SELECT id FROM campaigns WHERE id = $1',
      [id],
    );
    if (!existing) throw new NotFoundException('Campaign not found');
    const row = await this.db.one(
      `UPDATE campaigns
       SET name = COALESCE($2, name),
           slug = COALESCE($3, slug),
           description_en = COALESCE($4, description_en),
           description_bn = COALESCE($5, description_bn),
           image_url = COALESCE($6, image_url),
           starts_at = COALESCE($7, starts_at),
           ends_at = COALESCE($8, ends_at),
           discount_type = COALESCE($9, discount_type),
           discount_value = COALESCE($10, discount_value),
           coupon_code = COALESCE($11, coupon_code),
           included_ids = COALESCE($12::jsonb, included_ids),
           excluded_ids = COALESCE($13::jsonb, excluded_ids),
           outlet_scope = COALESCE($14::jsonb, outlet_scope),
           status = COALESCE($15, status),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        id,
        input.name ?? null,
        input.slug ?? null,
        input.descriptionEn ?? null,
        input.descriptionBn ?? null,
        input.imageUrl ?? null,
        input.startsAt ?? null,
        input.endsAt ?? null,
        input.discountType ?? null,
        input.discountValue ?? null,
        input.couponCode ?? null,
        input.includedIds ? JSON.stringify(input.includedIds) : null,
        input.excludedIds ? JSON.stringify(input.excludedIds) : null,
        input.outletScope ? JSON.stringify(input.outletScope) : null,
        input.status ?? null,
      ],
    );
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'CAMPAIGN_UPDATE', 'campaign', $4, $5::jsonb)`,
      [
        `aud-${randomUUID()}`,
        auth.userId,
        auth.role,
        id,
        JSON.stringify(input),
      ],
    );
    return row;
  }

  async deleteCampaign(auth: AuthContext, id: string) {
    const row = await this.db.one(
      'DELETE FROM campaigns WHERE id = $1 RETURNING id',
      [id],
    );
    if (!row) throw new NotFoundException('Campaign not found');
    await this.db.query(
      `INSERT INTO audit_logs (id, actor_id, actor_role, action, resource, resource_id, details)
       VALUES ($1, $2, $3, 'CAMPAIGN_DELETE', 'campaign', $4, '{}'::jsonb)`,
      [`aud-${randomUUID()}`, auth.userId, auth.role, id],
    );
    return { deleted: true };
  }
}
