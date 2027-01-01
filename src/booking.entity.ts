import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity()
export class Booking {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ nullable: true })
  roomNumber: string;

  @Column()
  guestName: string;

  @Column()
  mobile: string;

  @Column({ nullable: true })
  roomType: string;

  @Column()
  checkIn: string;

  @Column({ nullable: true })
  checkOut: string;

  @Column({ default: 'Normal Stay' })
  purpose: string;

  @Column({ default: 'Confirmed' })
  status: string;

  @Column({ type: 'int', default: 0 })
  amount: number;

  @Column({ type: 'int', nullable: true })
  manualAmount: number | null;

  @Column({ default: false })
  isManualAmount: boolean;

  @Column({ default: 'Pay at Hotel' })
  paymentMethod: string;

  @Column({ nullable: true })
  transactionId: string;

  @CreateDateColumn()
  createdAt: Date;
}
