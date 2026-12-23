import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../auth/auth.guard';
import type { AuthContext } from '../auth/auth.types';
import { WishlistService } from './wishlist.service';

@Controller('wishlist')
export class WishlistController {
  constructor(private readonly wishlistService: WishlistService) {}

  @Get()
  list(@CurrentUser() user: AuthContext) {
    return this.wishlistService.listForUser(user.userId);
  }

  @Post()
  add(@CurrentUser() user: AuthContext, @Body() body: { productId: string }) {
    return this.wishlistService.add(user.userId, body.productId);
  }

  @Delete(':productId')
  remove(
    @CurrentUser() user: AuthContext,
    @Param('productId') productId: string,
  ) {
    return this.wishlistService.remove(user.userId, productId);
  }
}
