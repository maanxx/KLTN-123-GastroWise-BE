// src/users/dto/create-user.dto.ts

import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsString,
  MinLength,
  IsOptional,
  IsUrl,
} from 'class-validator'; // 1. Thêm IsOptional, IsUrl

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  username: string;

  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  password: string;

  @IsOptional()
  @IsString()
  firstName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  @IsOptional()
  @IsUrl()
  picture?: string;

  @IsOptional()
  @IsIn(['user', 'owner', 'admin', 'super_admin'])
  role?: 'user' | 'owner' | 'admin' | 'super_admin';
}
