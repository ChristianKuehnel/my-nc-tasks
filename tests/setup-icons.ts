// Native font assets are not available to the Jest renderer. Screen tests
// exercise the real pressables, including their labels and disabled state.
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-symbols', () => ({ SymbolView: jest.fn(() => null) }));
