import { IsEmail, MaxLength } from 'class-validator';

export class SendTestEmailDto {
  @IsEmail()
  @MaxLength(254)
  to!: string;
}
