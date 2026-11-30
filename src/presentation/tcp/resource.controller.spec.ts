import { ResourceController } from './resource.controller';

describe('ResourceController', () => {
  it('answers the smoke operation', () => {
    expect(new ResourceController().ping()).toEqual({
      service: 'w-resource-management',
      ok: true,
    });
  });
});
