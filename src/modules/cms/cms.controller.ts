import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import { CmsService, type CmsSectionInput } from './cms.service';

@Controller()
export class CmsController {
  constructor(private readonly cms: CmsService) {}

  @Public()
  @Get('cms/homepage')
  getPublicHomepage() {
    return this.cms.getPublicHomepage();
  }

  @RequirePermission('catalog:update')
  @Get('admin/cms/sections')
  listAdminSections() {
    return this.cms.listAdminSections();
  }

  @RequirePermission('catalog:update')
  @Post('admin/cms/sections')
  createSection(
    @CurrentUser() auth: AuthContext,
    @Body() body: CmsSectionInput,
  ) {
    return this.cms.createSection(auth, body);
  }

  @RequirePermission('catalog:update')
  @Patch('admin/cms/sections/:id')
  updateSection(
    @CurrentUser() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: Partial<CmsSectionInput>,
  ) {
    return this.cms.updateSection(auth, id, body);
  }

  @RequirePermission('catalog:update')
  @Delete('admin/cms/sections/:id')
  deleteSection(@CurrentUser() auth: AuthContext, @Param('id') id: string) {
    return this.cms.deleteSection(auth, id);
  }

  @Public()
  @Get('banners')
  listPublicBanners() {
    return this.cms.listPublicBanners();
  }

  @RequirePermission('catalog:update')
  @Get('admin/banners')
  listAdminBanners() {
    return this.cms.listAdminBanners();
  }

  @RequirePermission('catalog:update')
  @Post('admin/banners')
  createBanner(
    @CurrentUser() auth: AuthContext,
    @Body() body: Record<string, any>,
  ) {
    return this.cms.createBanner(auth, body);
  }

  @RequirePermission('catalog:update')
  @Patch('admin/banners/:id')
  updateBanner(
    @CurrentUser() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: Record<string, any>,
  ) {
    return this.cms.updateBanner(auth, id, body);
  }

  @RequirePermission('catalog:update')
  @Delete('admin/banners/:id')
  deleteBanner(@CurrentUser() auth: AuthContext, @Param('id') id: string) {
    return this.cms.deleteBanner(auth, id);
  }

  @Public()
  @Get('campaigns/active')
  listActiveCampaigns() {
    return this.cms.listActiveCampaigns();
  }

  @RequirePermission('catalog:update')
  @Get('admin/campaigns')
  listAdminCampaigns() {
    return this.cms.listAdminCampaigns();
  }

  @RequirePermission('catalog:update')
  @Post('admin/campaigns')
  createCampaign(
    @CurrentUser() auth: AuthContext,
    @Body() body: Record<string, any>,
  ) {
    return this.cms.createCampaign(auth, body);
  }

  @RequirePermission('catalog:update')
  @Patch('admin/campaigns/:id')
  updateCampaign(
    @CurrentUser() auth: AuthContext,
    @Param('id') id: string,
    @Body() body: Record<string, any>,
  ) {
    return this.cms.updateCampaign(auth, id, body);
  }

  @RequirePermission('catalog:update')
  @Delete('admin/campaigns/:id')
  deleteCampaign(@CurrentUser() auth: AuthContext, @Param('id') id: string) {
    return this.cms.deleteCampaign(auth, id);
  }
}
