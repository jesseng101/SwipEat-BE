import { describe, expect, it } from 'vitest';

import { extractStreet } from './streets.js';

describe('extractStreet', () => {
  it.each([
    ['142 Ba Đình, P. 10, Quận 8, TP. HCM', 'Ba Đình'],
    ['185k Cống Quỳnh, P. Nguyễn Cư Trinh, Quận 1, TP. HCM', 'Cống Quỳnh'],
    ['2 - 6 Bis Điện Biên Phủ, Quận 1, TP. HCM', 'Điện Biên Phủ'],
    ['2-2A Trần Hưng Đạo, P. Bến Thành, Quận 1, TP. HCM', 'Trần Hưng Đạo'],
    ['1237/31 Hoàng Sa, P. 5, Tân Bình, TP. HCM', 'Hoàng Sa'],
    ['435/47/27 Huỳnh Tấn Phát, P. Tân Thuận Đông, Quận 7, TP. HCM', 'Huỳnh Tấn Phát'],
    ['214/C40 Nguyễn Trãi, P. Nguyễn Cư Trinh, Quận 1, TP. HCM', 'Nguyễn Trãi'],
    ['718Bis Kinh Dương Vương, P. 13, Quận 6, TP. HCM', 'Kinh Dương Vương'],
    ['59C Mạc Đĩnh Chi, Quận 1, TP. HCM', 'Mạc Đĩnh Chi'],
    ['283/22 Cách Mạng Tháng 8, P. 12, Quận 10, TP. HCM', 'Cách Mạng Tháng 8'],
    ['Tầng 1, 168/4 Bàu Cát 1, P. 12, Tân Bình, TP. HCM', 'Bàu Cát 1'],
    ['TTTM Maximark, 15 - 17 Cộng Hòa, P. 4, Tân Bình, TP. HCM', 'Cộng Hòa'],
    ['Saigon Star Hotel, 204 Nguyễn Thị Minh Khai, Quận 3, TP. HCM', 'Nguyễn Thị Minh Khai'],
    ['254 Nguyễn Văn Nghi, Gò Vấp, TP. HCM', 'Nguyễn Văn Nghi'],
    ['Số 12 Đường Lê Lợi, P. Bến Nghé, Quận 1, TP. HCM', 'Lê Lợi'],
  ])('%s → %s', (address, street) => {
    expect(extractStreet(address)).toBe(street);
  });

  it.each([
    '008 Lô G Chung Cư Miếu Nổi, P. 3, Bình Thạnh, TP. HCM',
    'BigC An Lạc, Quốc Lộ 1A, P. Bình Trị Đông, Bình Tân, TP. HCM',
    'Kiot 5 Chợ Bến Thành, Quận 1, TP. HCM',
    '',
  ])('%j → null', (address) => {
    expect(extractStreet(address)).toBeNull();
  });
});
