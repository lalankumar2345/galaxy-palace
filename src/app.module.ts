import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { Room } from './room.entity';
import { Admin } from './admin.entity';
import { Booking } from './booking.entity';

@Module({
  imports: [
    TypeOrmModule.forRoot({
  type: 'mysql',
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
  username: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'hotel_galaxy_db',
  entities: [__dirname + '/**/*.entity{.ts,.js}'],
  synchronize: true,
  ssl: process.env.DB_HOST ? { rejectUnauthorized: true } : false,
}),
    TypeOrmModule.forFeature([Room, Admin, Booking]),
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}