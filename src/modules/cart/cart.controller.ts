import { Body, Controller, Post } from '@nestjs/common';
import { Public } from '../auth/auth.guard';
import { CartService } from './cart.service';
import type { ValidateCartInput } from './cart.service';

@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Public()
  @Post('validate')
  validate(@Body() body: ValidateCartInput) {
    return this.cartService.validateCart(body);
  }
}
