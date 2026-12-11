import { Entity, Column, PrimaryGeneratedColumn } from 'typeorm';

@Entity()
export class Room {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  roomNumber: string;

  @Column()
  type: string;
@Column({ default: 1000 })
price: number;

  @Column({ default: false })
  isBooked: boolean;

  @Column({ nullable: true })
  guestName: string;

  @Column({ nullable: true })
  mobileNumber: string;

  @Column({ nullable: true })
  checkInDate: string;

  @Column({ nullable: true })
  checkOutDate: string;
}