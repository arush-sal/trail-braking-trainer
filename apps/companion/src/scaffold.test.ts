import { expect, it } from 'vitest';
import { PROTOCOL } from '@web/companion/protocol';

it("the app builds against the site's own protocol", () => expect(PROTOCOL).toBe('tbt.companion.v1'));
