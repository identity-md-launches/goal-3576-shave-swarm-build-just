const fakeHex = ['00000000', '00000000', '00000000', '00000000'].join('').repeat(2);
const pemHeader = (...words) => ['-----BEGIN ', words.join(' '), '-----'].join('');
const fakePassword = ['fake', 'fixture', 'password'].join('-');
const fakeApiKey = ['fake', 'fixture', 'api', 'key'].join('-');
const fakeToken = ['fake', 'fixture', 'token'].join('-');

export default {
  'hex-private-key': {
    matches: [
      `const privateKey = "0x${fakeHex}";`,
      `"SIGNING_KEY": '${fakeHex}',`,
      `deployer_key=0x${fakeHex}`,
      `export ETH_PRIVATE_KEY=0x${fakeHex}`,
    ],
    misses: [
      `const transactionHash = "0x${fakeHex}";`,
      `privateKey = "${fakeHex.slice(1)}"`,
      `privateKey = ${fakeHex}0`,
    ],
  },
  'pem-private-key': {
    matches: [
      pemHeader('PRIVATE', 'KEY'),
      pemHeader('RSA', 'PRIVATE', 'KEY'),
      pemHeader('ENCRYPTED', 'PRIVATE', 'KEY'),
    ],
    misses: [pemHeader('PUBLIC', 'KEY'), pemHeader('CERTIFICATE')],
  },
  'hardcoded-password': {
    matches: [`dbPassword = "${fakePassword}"`, `"db_password": '${fakePassword}'`],
    misses: ['password = process.env.DB_PASSWORD', 'password = ""', 'password = "prefix-" + secret'],
  },
  'hardcoded-api-key': {
    matches: [`export SERVICE_API_KEY='${fakeApiKey}'`, `"apiKey": "${fakeApiKey}"`],
    misses: ['apiKey = settings.apiKey', 'apiKeyName = "SERVICE_API_KEY"'],
  },
  'url-credentials': {
    matches: [
      ['postgresql://', 'fake-user', ':', fakePassword, '@example.invalid/db'].join(''),
      ['https://', 'fake-user', ':', fakePassword, '@[::1]:8443'].join(''),
      // Closing delimiters after the host (review 03 ID rules-secrets-06).
      ['const url = `https://', 'fake-user', ':', fakePassword, '@example.invalid`;'].join(''),
      ['urls = [', '"x", ', 'https://', 'fake-user', ':', fakePassword, '@example.invalid]'].join(''),
      ['config = {', 'url: ', 'redis://', 'fake-user', ':', fakePassword, '@example.invalid}'].join(''),
      ['[https://', 'fake-user', ':', fakePassword, '@[::1]]'].join(''),
    ],
    misses: [
      'https://fake-user@example.invalid/',
      'https://fake-user:@example.invalid/',
      '`https://fake-user:@example.invalid`',
      ['https:/', 'fake-user', ':', fakePassword, '@example.invalid/'].join(''),
      ['https://', 'fake-user', ':', fakePassword, '@'].join(''),
      ['https://', 'fake-user', ':', fakePassword, '@-example.invalid/'].join(''),
      ['https://', 'fake-user', ':', fakePassword, '@example_invalid/'].join(''),
    ],
  },
  'hardcoded-access-token': {
    matches: [`serviceAccessToken = '${fakeToken}'`, `"refresh_token": "${fakeToken}"`],
    misses: ['accessToken = getToken()', 'tokenType = "Bearer"'],
  },
};
