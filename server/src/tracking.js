export function parseCourierLocation(input) {
  const { latitude, longitude, accuracy } = input || {};
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
    typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
    (accuracy !== undefined && (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 10000))) {
    return null;
  }
  return { latitude, longitude, ...(accuracy === undefined ? {} : { accuracy }) };
}
