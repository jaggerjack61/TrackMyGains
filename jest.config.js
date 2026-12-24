module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  moduleNameMapper: {
    '^@/services/database$': '<rootDir>/services/database.web.ts',
    '^@/(.*)$': '<rootDir>/$1',
  },
};
